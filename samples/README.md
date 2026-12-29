# Samples

This directory contains sample projects demonstrating orval with various frameworks and configurations. Each sample is a standalone project within the monorepo workspace.

## Adding a Sample

Create a directory under `samples/` with the five files described below, then run `vp install` to link `orval@workspace`. The sample does not need to be directly under `samples/` and can be under `samples/<GROUP NAME>/`.

```text
samples/
└── <sample-name>/
    ├── package.json
    ├── orval.config.ts
    ├── tsconfig.json
    ├── vitest.snapshots.ts
    └── api-generation.spec.ts
```

### `package.json`

Update `<ORVAL OUTPUT DIR>`

```jsonc
{
  // other props omitted...
  "scripts": {
    "generate-api": "vp exec orval",
    "test:snapshots": "vp test run --config vitest.snapshots.ts",
    "test:snapshots:update": "vp run test:snapshots --update",
    "test": "tsc --noEmit",
  },
  "devDependencies": {
    "orval": "workspace:*",
    "prettier": "catalog:",
    "vite-plus": "catalog:"
  },
}
```

`test` must type-check the generated client and the code that uses it. At the end of `vp run -w test:samples`, after the clients are generated, a script fails if a `.ts`, `.tsx` or `.vue` file is left out. It ignores `*.config.ts`, `vitest.*.ts`, `*.spec.ts` and `*.test-d.ts`. If the root `tsconfig.json` has `"files": []`, name the app project: `tsc --noEmit -p tsconfig.app.json`. Use `vue-tsc` for Vue components.

> [!IMPORTANT]
> Remember to run `vp install` to link `orval@workspace`.

### `orval.config.ts`

Update paths.

```ts
import { defineConfig } from 'orval';

export default defineConfig({
  <PROJECT_NAME>: {
    input: './<OPENAPI SPEC FILE>',
    output: {
      // DO NOT PUT OTHER FILES IN THE OUTPUT DIR
      target: './<OUTPUT DIR>',

      // keep these
      formatter: 'prettier',
      clean: true,
    },
  },
});
```

### `tsconfig.json`

Update `<OUTPUT DIR>`, and add the directories of the code that uses the client. A sample under `samples/<GROUP NAME>/` needs one more `../` in `extends`.

```jsonc
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "lib": ["esnext", "dom"],
    "noEmit": true,
    "declaration": false,
    "declarationMap": false,
    "emitDeclarationOnly": false,
  },
  "include": ["<OUTPUT DIR>"],
}
```

### `vitest.snapshots.ts`

No changes needed.

```ts
import { defineConfig } from 'vite-plus';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  test: {
    name: { label: pkg.name },
    include: ['api-generation.spec.ts'],
    silent: 'passed-only',
  },
});
```

### `api-generation.spec.ts`

Update the paths.

- import path to **snapshot-testing**
- `dirs` to point to `<ORVAL OUTPUT DIR>`
- `rootDir` to point repo root

```ts
import path from 'node:path';
import { describeApiGenerationSnapshots } from '../../test-utils/snapshot-testing';

await describeApiGenerationSnapshots({
  dirs: [path.resolve(import.meta.dirname, '<PATH>', '<TO>', '<OUTPUT>')],
  snapshotsDir: path.resolve(import.meta.dirname, '__snapshots__'),
  rootDir: path.resolve(import.meta.dirname, '..', '..'), // should match the `..` in the import above
});
```
