import { exec } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

// Fails when the `test` script of a sample with a `generate-api` script leaves
// a source file unchecked. Run it after generation: some samples gitignore
// their generated client.

const samplesDir = path.resolve(import.meta.dirname, '../samples');

// Checks that cannot list their files, each with a compiler command that lists
// the same project. The script ignores `.svelte` files, as `tsc` cannot list
// them. `ng test` is absent because it skips files that nothing imports.
const listCommands = new Map([
  ['nuxt typecheck', 'vue-tsc -p .nuxt/tsconfig.app.json'],
  ['svelte-check --tsconfig ./tsconfig.json', 'tsc -p tsconfig.json'],
]);

const skippedDir = /^(node_modules|__snapshots__|\..+)$/;
const toolFile = /^vitest\.\w+\.ts$|\.(config|spec|test-d)\.ts$/;

const samples = findFiles('**/package.json', samplesDir);
/** @type {string[]} */
const problems = [];

// One compiler per CPU, to limit memory. The workers share one iterator, so
// each takes the next sample.
const queue = samples.values();
await Promise.all(
  Array.from({ length: availableParallelism() }, async () => {
    for (const manifest of queue) {
      problems.push(...(await checkSample(manifest)));
    }
  }),
);

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}

/** @param {string} manifest */
async function checkSample(manifest) {
  const cwd = path.join(samplesDir, path.dirname(manifest));
  const { scripts = {} } = JSON.parse(
    readFileSync(path.join(samplesDir, manifest), 'utf8'),
  );
  if (!scripts['generate-api']) return [];

  const checked = new Set();
  for (const command of getListCommands(scripts)) {
    const { stdout } = await promisify(exec)(
      `vp exec ${command} --listFilesOnly`,
      { cwd, maxBuffer: 2 ** 26 },
    );
    for (const file of stdout.split(/\r?\n/)) {
      checked.add(path.resolve(cwd, file));
    }
  }

  return findFiles('**/*.{ts,tsx,vue}', cwd)
    .filter(
      (file) =>
        !toolFile.test(path.basename(file)) &&
        !checked.has(path.resolve(cwd, file)),
    )
    .map(
      (file) =>
        `samples/${path.dirname(manifest)}: the "test" script does not type-check ${file}`,
    );
}

/**
 * @param {string} pattern
 * @param {string} cwd
 */
function findFiles(pattern, cwd) {
  return globSync(pattern, {
    cwd,
    exclude: (file) => skippedDir.test(path.basename(file)),
  });
}

/** @param {Record<string, string>} scripts */
function getListCommands(scripts) {
  return (scripts.test ?? '')
    .replace(/^vp run (\S+)$/, (_, name) => scripts[name])
    .split(' && ')
    .map((command) =>
      /^(vue-)?tsc /.test(command) ? command : listCommands.get(command),
    )
    .filter((command) => command !== undefined);
}
