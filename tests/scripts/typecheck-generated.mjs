import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const testsRoot = resolve(__dirname, '..');
const generatedDir = join(testsRoot, 'generated');

if (!existsSync(generatedDir)) {
  console.error(
    'Error: generated/ directory not found. Run generate-api first.',
  );
  process.exit(1);
}

const folders = readdirSync(generatedDir)
  .filter((f) => statSync(join(generatedDir, f)).isDirectory())
  .sort();

// Files that are generated but do not compile yet. Every entry is a defect with
// its own fix; none of them may be widened to swallow a new failure.
/** @type {Map<string, string[]>} */
const excludedByFolder = new Map();

/**
 * @typedef {{ label: string, ok: boolean, elapsed: string, error: string }} TypecheckResult
 */

/** @type {TypecheckResult[]} */
const results = [];
let hasFailure = false;

/**
 * Typecheck one generated corpus. `slug` names the throwaway tsconfig; `label`
 * is what the console and the summary show.
 *
 * @param {string} slug
 * @param {Record<string, unknown>} config
 * @param {string} [label]
 * @param {{ verifyCompiledFiles?: (files: Set<string>) => string | null }} [options]
 */
function typecheck(slug, config, label = slug, options = {}) {
  const tmpTsconfig = join(testsRoot, `tsconfig.${slug}.json`);

  writeFileSync(tmpTsconfig, JSON.stringify(config, null, 2));

  process.stdout.write(`⏳ ${label}...`);
  const start = performance.now();
  let ok = true;
  let error = '';

  const tscArgs = ['tsc', '--noEmit'];
  if (options.verifyCompiledFiles) {
    tscArgs.push('--listFiles');
  }
  tscArgs.push('--project', tmpTsconfig);

  try {
    const stdout = execFileSync('bunx', tscArgs, {
      cwd: testsRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
    }).toString();

    if (options.verifyCompiledFiles) {
      const compiledFiles = new Set(
        stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((filePath) =>
            relative(testsRoot, resolve(testsRoot, filePath)).replaceAll(
              '\\',
              '/',
            ),
          ),
      );
      const verificationError = options.verifyCompiledFiles(compiledFiles);
      if (verificationError) {
        ok = false;
        error = verificationError;
      }
    }
  } catch (caught) {
    ok = false;
    error = readExecError(caught);
  }

  const elapsed = ((performance.now() - start) / 1000).toFixed(2);
  results.push({ label, ok, elapsed, error });

  if (ok) {
    console.log(` ✅ ${elapsed}s`);
  } else {
    console.log(` ❌ ${elapsed}s`);
    const lines = error.split('\n').slice(0, 20).join('\n');
    console.log(`   ${lines}\n`);
  }

  try {
    unlinkSync(tmpTsconfig);
  } catch {}

  return ok;
}

/**
 * Recursively lists `.ts`/`.tsx` files under a directory relative to `testsRoot`.
 *
 * @param {string} relativeDir
 * @returns {string[]}
 */
function listTsFiles(relativeDir) {
  const absDir = join(testsRoot, relativeDir);
  /** @type {string[]} */
  const files = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const relPath = `${relativeDir}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...listTsFiles(relPath));
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) {
      files.push(relPath);
    }
  }
  return files;
}

/** @param {unknown} caught */
function readExecError(caught) {
  if (!(caught instanceof Error)) return 'typecheck failed';
  const output =
    /** @type {Error & { stderr?: { toString(): string }, stdout?: { toString(): string } }} */ (
      caught
    );
  return (
    output.stderr?.toString() || output.stdout?.toString() || caught.message
  );
}

console.log(`\nTypechecking ${folders.length} generated clients...\n`);

for (const folder of folders) {
  /** @type {{ extends: string, include: string[], exclude?: string[] }} */
  const config = {
    extends: './tsconfig.json',
    // `regressions` holds hand-written compile-time tests that import generated
    // code and exercise its public types (e.g. the #1177 onMutate regression),
    // so a narrowed option type fails the typecheck.
    include: [`generated/${folder}`, 'mutators', 'regressions'],
  };

  const exclude = excludedByFolder.get(folder);

  if (exclude) {
    config.exclude = exclude;
  }

  if (!typecheck(folder, config)) hasFailure = true;
}

// ─── exactOptionalPropertyTypes gate (#3909) ─────────────────────────────
// Under this flag an optional property may be *absent* but never *present and
// `undefined`, which is how every Angular `httpResource` client stopped
// compiling in #3909. The gate lists the fixtures that emit the httpResource
// request-extension helper.
const exactOptionalFolders = [
  'base-url-token-both',
  'base-url-token-http-resource',
  'bigint-requests',
  'bigint-requests-without-options',
  'dates-transform-split-both',
  'dates-transform-split-http-resource',
  'dates-transform-tags-both',
  'dates-transform-tags-http-resource',
  'dates-transform-tags-split-both',
  'dates-transform-tags-split-http-resource',
  'http-resource-both-tags-split',
  'http-resource-headers',
  'http-resource-multi-content',
  'http-resource-request-extension-multi-content',
  'http-resource-tags',
  'http-resource-tags-split-barrel',
  'http-resource-zod',
  'http-resource-zod-disabled',
  'issue-3624',
  'issue-3705-http-resource',
  'issue-3712-http-resource',
  'multi-content-request-options',
  'url-encode-parameters-http-resource',
];

console.log(
  `\nTypechecking ${exactOptionalFolders.length} httpResource clients with exactOptionalPropertyTypes...\n`,
);

if (
  !typecheck(
    'exact-optional',
    {
      extends: './tsconfig.json',
      compilerOptions: { exactOptionalPropertyTypes: true },
      include: exactOptionalFolders.map((f) => `generated/angular/${f}`),
    },
    'angular (exactOptionalPropertyTypes)',
  )
) {
  hasFailure = true;
}

// An operation with several response media types declares its own variables, so
// each one has to be used (#4968).
if (
  !typecheck(
    'no-unused-angular',
    {
      extends: './tsconfig.json',
      compilerOptions: { noUnusedLocals: true },
      include: [
        'generated/angular/bigint-requests',
        'generated/angular/multi-content-request-options',
      ],
    },
    'angular (noUnusedLocals)',
  )
) {
  hasFailure = true;
}

// The same gate for react-query, where `queryOptions()` type-checks the emitted
// literal instead of an `as` cast laundering it, so the caller-options spread
// must not widen `queryFn` to `… | undefined` (#4163), and the infinite-query
// page-param merge must not set an optional param to `undefined` (#4223). The
// axios-mutator fixtures have unrelated `exactOptionalPropertyTypes` failures
// of their own, so they are not listed.
const reactQueryExactOptionalFolders = [
  'issue-4223',
  'prefetch-serializable-headers',
];

console.log(
  `\nTypechecking ${reactQueryExactOptionalFolders.length} react-query client with exactOptionalPropertyTypes...\n`,
);

if (
  !typecheck(
    'exact-optional-react-query',
    {
      extends: './tsconfig.json',
      compilerOptions: { exactOptionalPropertyTypes: true },
      include: [
        ...reactQueryExactOptionalFolders.map(
          (f) => `generated/react-query/${f}`,
        ),
        'regressions/react-query-exact-optional.ts',
      ],
    },
    'react-query (exactOptionalPropertyTypes)',
  )
) {
  hasFailure = true;
}

// The reusable Effect constants declare optional keys as `?: T` under
// `exactOptional`, which only holds against the schemas under this flag.
if (
  !typecheck(
    'exact-optional-effect',
    {
      extends: './tsconfig.json',
      compilerOptions: { exactOptionalPropertyTypes: true },
      include: ['generated/effect/reusable-schemas-exact-optional'],
    },
    'effect (exactOptionalPropertyTypes)',
  )
) {
  hasFailure = true;
}

// vue-query builds the same page-param merge around `toValue(params)` (#4223).
const vueQueryExactOptionalFolders = ['issue-4223'];

console.log(
  `\nTypechecking ${vueQueryExactOptionalFolders.length} vue-query client with exactOptionalPropertyTypes...\n`,
);

if (
  !typecheck(
    'exact-optional-vue-query',
    {
      extends: './tsconfig.json',
      compilerOptions: { exactOptionalPropertyTypes: true },
      include: vueQueryExactOptionalFolders.map(
        (f) => `generated/vue-query/${f}`,
      ),
    },
    'vue-query (exactOptionalPropertyTypes)',
  )
) {
  hasFailure = true;
}

console.log(
  `\nTypechecking pinia-colada client with exactOptionalPropertyTypes...\n`,
);

if (
  !typecheck(
    'exact-optional-pinia-colada',
    {
      extends: './tsconfig.json',
      compilerOptions: { exactOptionalPropertyTypes: true },
      include: ['generated/pinia-colada/exact-optional-infinite'],
    },
    'pinia-colada (exactOptionalPropertyTypes)',
  )
) {
  hasFailure = true;
}

// Mocks only compile under the flag with `override.mock.exactOptional`, which
// leaves an optional key out instead of setting it to `undefined` (#3912).
const mockExactOptionalFolders = [
  'exact-optional-allof',
  'exact-optional-native-enum',
  'exact-optional-petstore',
];

console.log(
  `\nTypechecking ${mockExactOptionalFolders.length} mock clients with exactOptionalPropertyTypes...\n`,
);

if (
  !typecheck(
    'exact-optional-mock',
    {
      extends: './tsconfig.json',
      compilerOptions: { exactOptionalPropertyTypes: true },
      include: mockExactOptionalFolders.map((f) => `generated/mock/${f}`),
    },
    'mock (exactOptionalPropertyTypes)',
  )
) {
  hasFailure = true;
}

// Valibot's `exactOptional` is for projects with this flag. The types declared
// for recursive constants must leave `undefined` out of optional keys (#4486).
console.log(
  `\nTypechecking valibot schemas with exactOptionalPropertyTypes...\n`,
);

if (
  !typecheck(
    'exact-optional-valibot',
    {
      extends: './tsconfig.json',
      compilerOptions: { exactOptionalPropertyTypes: true },
      include: [
        'generated/valibot/model-types-exact-optional',
        'regressions/valibot-exact-optional-types.ts',
      ],
    },
    'valibot (exactOptionalPropertyTypes)',
  )
) {
  hasFailure = true;
}

// ─── erasableSyntaxOnly gate (#5011) ─────────────────────────────────────
// TypeScript 5.8+ / Node type stripping forbids non-erasable syntax such as
// native TypeScript `enum` declarations. Native enum fixtures stay in the
// regular typecheck above; this separate pass checks every other generated
// client, mutator, and handwritten regression while excluding ONLY the
// intentional `enumGenerationType: 'enum'` outputs and the regression test
// that imports one of them.
const erasableSyntaxOnlyExcludes = [
  'generated/default/enums/native',
  'generated/default/openapi-3.0-nullable-ref-enum-native-enums',
  'generated/mock/enums-inline-tags-split-native',
  'generated/mock/exact-optional-native-enum',
  'regressions/openapi-3.0-nullable-ref-enum.ts',
];

/** @param {string} relPath */
function isExcludedFromErasableSyntaxOnly(relPath) {
  return erasableSyntaxOnlyExcludes.some(
    (excluded) => relPath === excluded || relPath.startsWith(`${excluded}/`),
  );
}

const allProjectTsFiles = [
  ...folders.flatMap((folder) => listTsFiles(`generated/${folder}`)),
  ...listTsFiles('mutators'),
  ...listTsFiles('regressions'),
];
const expectedErasableFiles = allProjectTsFiles.filter(
  (file) => !isExcludedFromErasableSyntaxOnly(file),
);
const excludedErasableFiles = allProjectTsFiles.filter((file) =>
  isExcludedFromErasableSyntaxOnly(file),
);

console.log(
  `\nTypechecking ${expectedErasableFiles.length} files with erasableSyntaxOnly (excluding ${excludedErasableFiles.length} intentional native-enum files)...\n`,
);

if (
  !typecheck(
    'erasable-syntax-only',
    {
      extends: './tsconfig.json',
      compilerOptions: { erasableSyntaxOnly: true },
      include: [
        ...folders.map((folder) => `generated/${folder}`),
        'mutators',
        'regressions',
      ],
      exclude: erasableSyntaxOnlyExcludes,
    },
    'all clients (erasableSyntaxOnly)',
    {
      verifyCompiledFiles(compiledFiles) {
        const missing = expectedErasableFiles.filter(
          (file) => !compiledFiles.has(file),
        );
        if (missing.length > 0) {
          return `erasableSyntaxOnly missed ${missing.length} expected file(s): ${missing.slice(0, 10).join(', ')}`;
        }
        const staleExcludes = erasableSyntaxOnlyExcludes.filter(
          (excluded) => !existsSync(join(testsRoot, excluded)),
        );
        if (staleExcludes.length > 0) {
          return `erasableSyntaxOnly has stale exclude(s): ${staleExcludes.join(', ')}`;
        }
        const unexpectedlyIncluded = excludedErasableFiles.filter((file) =>
          compiledFiles.has(file),
        );
        if (unexpectedlyIncluded.length > 0) {
          return `erasableSyntaxOnly unexpectedly compiled excluded native-enum file(s): ${unexpectedlyIncluded.slice(0, 10).join(', ')}`;
        }
        return null;
      },
    },
  )
) {
  hasFailure = true;
}

console.log('\n--- Summary ---\n');
const labelWidth = Math.max(...results.map((r) => r.label.length));
for (const r of results) {
  const status = r.ok ? '✅' : '❌';
  console.log(`${status} ${r.label.padEnd(labelWidth)} ${r.elapsed}s`);
}

if (hasFailure) {
  const failed = results.filter((r) => !r.ok).map((r) => r.label);
  console.log(`\n❌ Failed: ${failed.join(', ')}`);
  process.exit(1);
} else {
  console.log(`\n✅ All ${results.length} typecheck runs passed`);
}
