import { defineConfig, type UserConfig } from 'vite-plus';
import type { PackUserConfig } from 'vite-plus/pack';

type TaskCacheInput = string | { pattern: string; base: 'workspace' };

export const definePackage = (
  pack: PackUserConfig = {},
  test: UserConfig['test'] = {},
  extraTestCacheInputs: TaskCacheInput[] = [],
) =>
  defineConfig({
    pack: {
      entry: ['src/index.ts'],
      target: 'node22.19',
      platform: 'node',
      format: 'esm',
      tsconfig: 'tsconfig.build.json',
      dts: { sourcemap: true },
      exports: true,
      sourcemap: false,
      treeshake: true,
      unbundle: false,
      ...pack,
    },
    run: {
      tasks: {
        'build:release': {
          command: 'vp pack',
          dependsOn: ['clean', { task: 'build:release', from: 'dependencies' }],
          cache: {
            input: [
              'src/**',
              'package.json',
              'tsconfig.json',
              'tsconfig.build.json',
              'vite.config.ts',
              { pattern: 'tsconfig.base.json', base: 'workspace' },
              { pattern: 'packages/vite.config.base.ts', base: 'workspace' },
            ],
            output: ['dist/**'],
          },
        },
        'build:debug': {
          command: 'vp pack --unbundle --sourcemap --no-treeshake --no-minify',
          cache: false,
        },
        typecheck: {
          command: 'tsc --noEmit',
          cache: true,
          dependsOn: ['build:release'],
        },
        test: {
          command: 'vp test',
          cache: {
            // Cached tasks run without TMPDIR. `os.tmpdir()` then falls back to
            // /tmp, which some sandboxes make read-only.
            untrackedEnv: ['TMPDIR'],
            input: [{ auto: true }, ...extraTestCacheInputs],
          },
          dependsOn: ['build:release'],
        },
        clean: {
          command: 'rimraf dist',
          cache: false,
        },
        nuke: {
          command: 'rimraf dist node_modules',
          cache: false,
        },
      },
    },
    test: {
      passWithNoTests: true,
      // Several suites (notably packages/orval) do real filesystem work --
      // mkdtemp, generateSpec writing many small files, recursive rm -- plus
      // first-use dynamic imports of prettier/typescript/@orval/*. On
      // windows-latest that runs ~10x slower than ubuntu-latest, which put a
      // rotating set of tests over vitest's 5s default and made CI flaky.
      // hookTimeout matters too: some suites mkdtemp in beforeEach.
      testTimeout: 30_000,
      hookTimeout: 30_000,
      ...test,
    },
  });
