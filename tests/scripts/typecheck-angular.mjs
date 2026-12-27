// Type-checks the committed `angular` and `angular-query` fixtures against the
// latest release of one Angular version range:
//
//   node ./scripts/typecheck-angular.mjs 21
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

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

// Inside `tests`, so that `zod`, `msw` and the other packages that do not
// depend on Angular resolve from `tests/node_modules`.
const project = mkdtempSync(join(testsRoot, '.tmp-angular-'));

/** @param {string} command @param {string[]} args */
const run = (command, args) =>
  execFileSync(command, args, { cwd: project, stdio: 'inherit' });

try {
  for (const path of [
    'generated/angular',
    'generated/angular-query',
    'mutators',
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
  writeFileSync(
    join(project, 'tsconfig.json'),
    JSON.stringify({
      extends: '../tsconfig.json',
      // The date fixtures use `Temporal`.
      compilerOptions: { lib: ['es2022', 'dom', 'esnext.temporal'] },
      include: ['generated'],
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

  run('node', ['node_modules/typescript/bin/tsc', '--noEmit']);
  console.log(`The Angular fixtures compile on Angular ${angular}`);
} catch (error) {
  process.exitCode = 1;
  console.error(error instanceof Error ? error.message : error);
} finally {
  rmSync(project, { recursive: true, force: true });
}
