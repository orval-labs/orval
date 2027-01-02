import { defineConfig } from 'vite-plus';

// All fmt + lint config lives here (Vite+ recommends the config blocks over
// .oxfmtrc.json / .oxlintrc.json).
export default defineConfig({
  fmt: {
    singleQuote: true,
    printWidth: 80,
    sortImports: true,
    ignorePatterns: [
      '**/dist',
      '**/node_modules',
      '**/__snapshots__',
      '**/*.timestamp*',
      'samples',
      'docs',
      'tests/generated',
      '**/*.yaml',
      '**/*.yml',
      'packages/hono/src/zValidator.ts',
      'bun.lock',
    ],
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
      reportUnusedDisableDirectives: 'error',
    },
    plugins: ['oxc', 'typescript', 'unicorn', 'import'],
    categories: {
      correctness: 'error',
    },
    env: {
      builtin: true,
    },
    ignorePatterns: [
      '**/dist',
      '**/__snapshots__',
      '**/.bun',
      '**/*.timestamp*',
      '**/node_modules',
      'docs',
      'packages/hono/src/zValidator.ts',
      // Committed TypeDoc bundles: minified vendor output, not lintable source.
      'samples/react-app/docs-html/assets',
      'samples/react-app/docs-html-plugin/assets',
      'samples/**/.svelte-kit/**',
      'samples/**/*.test-d.ts',
      // Type-aware linting fails on a tsconfig with `contentMappers`, as it
      // cannot run content mappers yet
      // (https://github.com/oxc-project/oxc/issues/30721). The sample's
      // `test` script type-checks it with `tsc --runExternalCode`.
      'samples/content-mapper',
    ],
    rules: {
      'eslint/no-array-constructor': 'error',
      'typescript/ban-ts-comment': 'error',
      'typescript/no-empty-object-type': 'error',
      'typescript/no-explicit-any': 'error',
      'typescript/no-namespace': 'error',
      'typescript/no-require-imports': 'error',
      'typescript/no-unnecessary-type-constraint': 'error',
      'typescript/no-unsafe-function-type': 'error',
      'eslint/no-empty-function': 'error',
      'eslint/no-new-func': 'error',
      'typescript/no-non-null-assertion': 'error',
      'typescript/no-unnecessary-condition': 'error',
      'typescript/no-unnecessary-type-parameters': 'error',
      'typescript/no-unsafe-argument': 'error',
      'typescript/no-unsafe-assignment': 'error',
      'typescript/no-unsafe-call': 'error',
      'typescript/no-unsafe-member-access': 'error',
      'typescript/no-unsafe-return': 'error',
      'unicorn/new-for-builtins': 'error',
      'unicorn/no-anonymous-default-export': 'error',
      'unicorn/no-array-reduce': 'error',
      'unicorn/prefer-native-coercion-functions': 'error',
      // `disallowTypeAnnotations: false` keeps `typeof import('x')` legal; the
      // test files need it for `vi.importOriginal<typeof import('@orval/core')>()`.
      'typescript/consistent-type-imports': [
        'error',
        { disallowTypeAnnotations: false },
      ],
    },
    overrides: [
      {
        // Objects of `content` params are sent as JSON before the `String(value)`
        // fallback, which the key check does not tell the type checker. The
        // same goes for `form` objects.
        files: [
          'tests/generated/*/date-parameters*/**',
          'tests/generated/mcp/content-query-params-and-raw-bodies/**',
          'tests/generated/solid-start/json-query-params/**',
        ],
        rules: {
          'typescript/no-base-to-string': 'off',
        },
      },
      {
        // Samples and generated orval output — relax the rules
        files: ['samples/**', 'tests/generated/**'],
        rules: {
          'eslint/no-unused-vars': 'off',
          'eslint/no-extra-boolean-cast': 'off',
          'typescript/no-explicit-any': 'off',
          'typescript/no-empty-object-type': 'off',
          'typescript/no-unsafe-function-type': 'off',
          'typescript/no-require-imports': 'off',
          'unicorn/no-useless-spread': 'off',
          'unicorn/no-useless-fallback-in-spread': 'off',
          // Generators emit empty files on purpose (e.g. a client with no
          // operations for a tag).
          'unicorn/no-empty-file': 'off',
          'typescript/no-useless-default-assignment': 'off',
          'typescript/no-floating-promises': 'off',
          'typescript/no-misused-spread': 'off',
          'typescript/unbound-method': 'off',
          // Constraint-only allOf members are emitted as `unknown`, and
          // distinct schema aliases can expand to the same primitive
          // (`NullEnum` is `null`, two id refs are both `number`).
          'typescript/no-redundant-type-constituents': 'off',
          'typescript/no-duplicate-type-constituents': 'off',
          // Generators emit guards the spec types make redundant
          // (`value !== undefined`, `props ?? {}`) and pass JSON / SDK
          // values through. These fire on that output, not on hand-written
          // source.
          'typescript/no-unnecessary-condition': 'off',
          'typescript/no-unnecessary-type-parameters': 'off',
          'typescript/no-unsafe-argument': 'off',
          'typescript/no-unsafe-assignment': 'off',
          'typescript/no-unsafe-call': 'off',
          'typescript/no-unsafe-member-access': 'off',
          'typescript/no-unsafe-return': 'off',
          // Generated clients use empty callbacks, `!`, and `reduce`.
          'eslint/no-empty-function': 'off',
          'typescript/no-non-null-assertion': 'off',
          'unicorn/no-anonymous-default-export': 'off',
          'unicorn/no-array-reduce': 'off',
          // Generated output must not trip a consumer's linter. Stays `warn`
          // until every generator emits `import type` for type-only imports
          // (tracked per generator from #3931); then it flips to `error`
          // and this entry goes away.
          'typescript/consistent-type-imports': [
            'warn',
            { disallowTypeAnnotations: false },
          ],
        },
      },
      {
        // The modules of @orval/zod import each other in one direction only.
        files: ['packages/zod/src/**/*.ts'],
        rules: {
          'import/no-cycle': 'error',
          'eslint/max-lines': ['error', { max: 2600 }],
        },
      },
      {
        files: ['packages/zod/src/**/*.test.ts'],
        rules: {
          'eslint/max-lines': 'off',
        },
      },
    ],
  },
  staged: {
    '*.{ts,tsx,mts,cts,js,mjs,cjs,jsx}':
      'vp fmt --write --no-error-on-unmatched-pattern',
  },
  test: {
    projects: ['packages/*/vite.config.ts'],
  },
});
