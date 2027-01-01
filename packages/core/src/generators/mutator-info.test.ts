import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  fn0Param,
  fn1Param,
  fn2Param,
  fn3Param,
  fnCallback,
  fnNestedLambda2Param,
  lambda0Param,
  lambda1Param,
  lambda2Param,
  lambda3Param,
  nestedLambda0Param,
  nestedLambda1Param,
  nestedLambda2Param,
  nestedLambda3Param,
} from './__tests__/mutator-test-files/named-export-tests';
import { getMutatorInfo } from './mutator-info';

const basePath = path.join(import.meta.dirname, '__tests__/mutator-test-files');

describe('getMutatorInfo', () => {
  describe('default anonymous export', () => {
    it('should work for anonymous function with 0 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-function-0-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 0 });
    });

    it('should work for anonymous function with 1 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-function-1-args.ts'),
      );
      expect(result).toEqual({
        numberOfParams: 1,
        rejectsSecondArg: true,
      });
    });

    it('should work for anonymous function with 2 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-function-2-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 2, hasOptionalSecondArg: true });
    });

    it('should work for anonymous function with 3 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-function-3-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 3, hasOptionalSecondArg: true });
    });

    it('should work for anonymous lambda with 0 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-lambda-0-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 0 });
    });

    it('should work for anonymous lambda with 1 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-lambda-1-args.ts'),
      );
      expect(result).toEqual({
        numberOfParams: 1,
        rejectsSecondArg: true,
      });
    });

    it('should work for anonymous lambda with 2 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-lambda-2-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 2, hasOptionalSecondArg: true });
    });

    it('should work for anonymous lambda with 3 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-lambda-3-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 3, hasOptionalSecondArg: true });
    });

    it('should work for anonymous lambda returning lambda with 0 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-nested-lambda-0-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 0 });
    });

    it('should work for anonymous lambda returning lambda with 1 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-nested-lambda-1-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 1 });
    });

    it('should work for anonymous lambda returning lambda with 2 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-nested-lambda-2-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 2 });
    });

    it('should work for anonymous lambda returning lambda with 3 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'default-anonymous-nested-lambda-3-args.ts'),
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 3 });
    });
  });

  describe('named export', () => {
    it('should work for function with 0 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: fn0Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 0 });
    });

    it('should work for function with 1 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: fn1Param.name,
        },
      );
      expect(result).toEqual({
        numberOfParams: 1,
        rejectsSecondArg: true,
      });
    });

    it('should work for function with 2 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: fn2Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 2, hasOptionalSecondArg: true });
    });

    it('should work for function with 3 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: fn3Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 3, hasOptionalSecondArg: true });
    });

    it('should work for lambda with 0 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: lambda0Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 0 });
    });

    it('should work for lambda with 1 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: lambda1Param.name,
        },
      );
      expect(result).toEqual({
        numberOfParams: 1,
        rejectsSecondArg: true,
      });
    });

    it('should work for lambda with 2 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: lambda2Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 2, hasOptionalSecondArg: true });
    });

    it('should work for lambda with 3 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: lambda3Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 3, hasOptionalSecondArg: true });
    });

    it('should work for lambda returning lambda with 0 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: nestedLambda0Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 0 });
    });

    it('should work for lambda returning lambda with 1 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: nestedLambda1Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 1 });
    });

    it('should work for lambda returning lambda with 2 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: nestedLambda2Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 2 });
    });

    it('should work for lambda returning lambda with 3 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: nestedLambda3Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 3 });
    });

    it('should work for callback function with 2 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: fnCallback.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 2, hasOptionalSecondArg: true });
    });

    it('should work for function returning lambda with 2 args', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'named-export-tests.ts'),
        {
          namedExport: fnNestedLambda2Param.name,
        },
      );
      expect(result).toEqual({ numberOfParams: 0, returnNumberOfParams: 2 });
    });
  });

  describe('external module', () => {
    it('should work even if there are imports that cannot be resolved in external modules', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'external-module-tests', 'mutation.ts'),
      );
      expect(result).toEqual({ numberOfParams: 0 });
    });
  });

  describe('dynamic import', () => {
    // Regression test for https://github.com/orval-labs/orval/issues/1634.
    // esbuild preserves dynamic `import()` in its ESM output, so the bundled
    // code handed to acorn contains an `import()` expression. Acorn must be
    // able to parse it; otherwise the named export is reported as missing.
    it('should find named export when body contains await import()', async () => {
      const result = await getMutatorInfo(
        path.join(
          basePath,
          'dynamic-import-tests',
          'dynamic-import-named-export.ts',
        ),
        { namedExport: 'customInstance' },
      );
      expect(result).toEqual({
        numberOfParams: 1,
        rejectsSecondArg: true,
      });
    });
  });

  describe('named re-export', () => {
    // Regression test for https://github.com/orval-labs/orval/issues/2342.
    // A mutator file may re-export the configured mutator from another
    // package. The external module is not bundled, so orval cannot inspect
    // its arity and falls back to the standard single-arg mutator contract.
    it('should accept a named mutator re-export from an external module', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 're-export-tests', 'external-named-export.ts'),
        { namedExport: 'customInstance' },
      );
      expect(result).toEqual({ numberOfParams: 1, isArityUnknown: true });
    });
  });

  describe('factory call expression', () => {
    // Regression test for https://github.com/orval-labs/orval/issues/3402.
    // When a mutator is defined as `export const foo = makeFactory(...)` or
    // `export default makeFactory(...)` (e.g. `axios.create({...})`), the
    // declarator's init is a CallExpression. parseFunction can't read its
    // arity, so it reports the single-arg default and flags it as unknown.
    it('should treat a named export initialized by a CallExpression as a 1-arg function', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'call-expression-tests', 'factory-named-export.ts'),
        { namedExport: 'customInstance' },
      );
      expect(result).toEqual({ numberOfParams: 1, isArityUnknown: true });
    });

    it('should treat a default export initialized by a CallExpression as a 1-arg function', async () => {
      const result = await getMutatorInfo(
        path.join(
          basePath,
          'call-expression-tests',
          'factory-default-export.ts',
        ),
      );
      expect(result).toEqual({ numberOfParams: 1, isArityUnknown: true });
    });
  });

  // The inspection bundle is discarded after its arity is read, so it is built
  // at esbuild's default target. Downleveling it to the project's TypeScript
  // target warned on `import.meta` (the old `es6` fallback, which applied
  // whenever `compilerOptions.target` was absent), failed outright on a low
  // target, and rewrote default arguments out of the signature this parse
  // measures. See issues/4093 and issues/1185.
  describe('modern syntax in the inspected mutator', () => {
    it('reads arity from a mutator using import.meta and a default argument', async () => {
      const result = await getMutatorInfo(
        path.join(basePath, 'import-meta-mutator.ts'),
        { namedExport: 'importMetaMutator' },
      );

      // Two declared parameters — the default argument must not be hoisted out
      // of the signature, which is what a downleveled bundle would do.
      expect(result).toEqual({ numberOfParams: 2, hasOptionalSecondArg: true });
    });
  });

  describe('TypeScript syntax and bundler fallback', () => {
    let dir: string;

    const writeFixture = (name: string, source: string) => {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, source);
      return file;
    };

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-mutator-syntax-'));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('excludes TypeScript `this` parameters from arity', async () => {
      const file = writeFixture(
        'this-param.ts',
        'export function customInstance(this: unknown, url: string, options?: RequestInit) { return [url, options]; }\n',
      );
      const result = await getMutatorInfo(file, {
        root: dir,
        namedExport: 'customInstance',
      });
      expect(result).toEqual({ numberOfParams: 2, hasOptionalSecondArg: true });
    });

    it('measures the implementation arity when function overloads are present', async () => {
      const file = writeFixture(
        'overloads.ts',
        [
          'export function customInstance(url: string): Promise<unknown>;',
          'export function customInstance(url: string, options?: RequestInit): Promise<unknown>;',
          'export function customInstance(url: string, options?: RequestInit, extra?: boolean) {',
          '  return Promise.resolve([url, options, extra]);',
          '}',
        ].join('\n'),
      );
      const result = await getMutatorInfo(file, {
        root: dir,
        namedExport: 'customInstance',
      });
      expect(result).toEqual({ numberOfParams: 3 });
    });

    it('unwraps `as` and `satisfies` type expressions', async () => {
      const file = writeFixture(
        'wrapped.ts',
        [
          'type Fn = (a: string, b?: number) => unknown;',
          'export const asMutator = ((a: string, b?: number) => [a, b]) as Fn;',
          'export const satisfiesMutator = ((a: string, b?: number, c?: boolean) => [a, b, c]) satisfies (a: string, b?: number, c?: boolean) => unknown;',
          'export const hookMutator = () => {',
          '  return ((a: string, b?: number) => [a, b]) as Fn;',
          '};',
        ].join('\n'),
      );

      expect(
        await getMutatorInfo(file, { root: dir, namedExport: 'asMutator' }),
      ).toEqual({ numberOfParams: 2 });
      expect(
        await getMutatorInfo(file, {
          root: dir,
          namedExport: 'satisfiesMutator',
        }),
      ).toEqual({ numberOfParams: 3 });
      expect(
        await getMutatorInfo(file, { root: dir, namedExport: 'hookMutator' }),
      ).toEqual({ numberOfParams: 0, returnNumberOfParams: 2 });
    });

    it.each([
      ['a function', 'export function f(a: string) { return a; }'],
      ['an optional parameter', 'export const f = (a?: string) => a;'],
      ['a `this` parameter', 'export function f(this: void, a: string) {}'],
      ['an alias', 'const g = (a: string) => a;\nexport { g as f };'],
      ['another function', 'const g = (a: string) => a;\nexport const f = g;'],
    ])('knows that %s rejects a second argument', async (_, source) => {
      const file = writeFixture('one-argument.ts', source);

      expect(
        await getMutatorInfo(file, { root: dir, namedExport: 'f' }),
      ).toEqual({ numberOfParams: 1, rejectsSecondArg: true });
    });

    it.each([
      ['rest parameters', 'export const f = (...args: unknown[]) => args;'],
      [
        'an optional parameter',
        'export const f = (a: string, b?: string) => a;',
      ],
      ['a default value', "export const f = (a: string, b = '') => a;"],
      [
        'overloads',
        'export function f(a: string): void;\nexport function f(a: string, b: string): void;\nexport function f(a: string) {}',
      ],
      [
        'overloads of a default export',
        'export default function (a: string): void;\nexport default function (a: string, b: string): void;\nexport default function (a: string) {}',
        'default',
      ],
      [
        'overloads of a default export with a named implementation',
        'export default function (a: string): void;\nexport default function (a: string, b: string): void;\nexport default function impl(a: string) {}',
        'default',
      ],
      [
        'a type annotation',
        'type F = (a: string, b: string) => string;\nexport const f: F = (a) => a;',
      ],
      [
        'an annotated alias',
        'type F = (a: string, b: string) => string;\nconst g: F = (a) => a;\nexport const f = g;',
      ],
      [
        'a type assertion',
        'type F = (a: string, b: string) => string;\nexport const f = ((a) => a) as F;',
      ],
      ['a factory', 'export const f = create((a: string) => a);'],
      ['a re-export', "export { f } from './other';"],
    ])(
      'does not claim that a mutator with %s rejects a second argument',
      async (_, source, namedExport = 'f') => {
        const file = writeFixture('more-arguments.ts', source);

        const info = await getMutatorInfo(file, { root: dir, namedExport });

        expect(info).toBeDefined();
        expect(info).not.toHaveProperty('rejectsSecondArg');
      },
    );

    const headers = 'interface Options { headers?: HttpHeaders }';
    it.each<[string, string, object]>([
      ['(a: string, b: B, c?: C) => a', '', {}],
      ['(a: string, b?: B, c?: C) => a', '', { hasOptionalSecondArg: true }],
      [
        '(a: string, b = 1, c: C = {}) => a',
        '',
        { hasOptionalSecondArg: true },
      ],
      ['(a: string, b: B, c: C) => a', '', { requiresThirdArg: true }],
      ['(a: string, b: B, { d }: C) => a', '', { requiresThirdArg: true }],
      ['(a: string, b: B, c: C | undefined) => a', '', {}],
      ['(a: string, b: B, c: any) => a', '', {}],
      ['(a: string, b: B, c) => a', '', {}],
      [
        '(a: string, b: B, c?: { headers?: HttpHeaders | undefined }) => a',
        '',
        { thirdArgHeadersType: 'HttpHeaders' },
      ],
      [
        '(a: string, b: B, c?: Options) => a',
        headers,
        { thirdArgHeadersType: 'HttpHeaders' },
      ],
      [
        '(a: string, b: B, c?: Options) => a',
        'export type Options = { headers?: HttpHeaders | Record<string, string> };',
        {},
      ],
      // Callers do not see the parameters of the arrow function.
      ['((a, b: B, c: Options) => a) as F', headers, {}],
    ])(
      'reads what the parameters of %s require',
      async (mutator, declarations, expected) => {
        const file = writeFixture(
          'parameters.ts',
          `${declarations}\nexport const f = ${mutator};`,
        );

        expect(
          await getMutatorInfo(file, { root: dir, namedExport: 'f' }),
        ).toEqual({ numberOfParams: 3, ...expected });
      },
    );

    it('does not claim that a JavaScript mutator rejects a second argument', async () => {
      const file = writeFixture('mutator.js', 'export const f = (a) => a;');

      expect(
        await getMutatorInfo(file, { root: dir, namedExport: 'f' }),
      ).toEqual({ numberOfParams: 1 });
    });

    it('parses TSX mutators containing JSX', async () => {
      const file = writeFixture(
        'jsx-mutator.tsx',
        'export const customInstance = (url: string, options?: RequestInit) => { const el = <div />; return [url, options, el]; };\n',
      );
      const result = await getMutatorInfo(file, {
        root: dir,
        namedExport: 'customInstance',
      });
      expect(result).toEqual({ numberOfParams: 2, hasOptionalSecondArg: true });
    });

    it('matches esbuild parity on re-exports, type-shadowed names, and TS edge cases', async () => {
      const reexport = writeFixture(
        'default-specifier.ts',
        "import ext from '@orval-external/pkg';\nexport { ext as default };\n",
      );
      const shadowed = writeFixture(
        'type-shadow.ts',
        'export type customInstance = number;\nexport const customInstance = (a: string, b: number) => [a, b];\n',
      );
      const importEquals = writeFixture(
        'import-equals.ts',
        "export import customInstance = require('@orval-external/pkg');\n",
      );
      const varRedecl = writeFixture(
        'var-redecl.ts',
        'var f = (a: number, b: number, c: number) => [a, b, c];\nexport var f = (a: number, b: number) => [a, b];\n',
      );
      const cjsNumeric = writeFixture('cjs-num.cjs', 'module.exports = 42;\n');
      const invalidExport = writeFixture(
        'invalid-export.js',
        'export const f = (a, b) => a;\nexport { missing };\n',
      );
      const quotedDefault = writeFixture(
        'quoted-default.ts',
        'const f = (a: number, b: number) => [a, b];\nexport { f as "default" };\n',
      );
      const quotedDash = writeFixture(
        'quoted-dash.ts',
        'const f = (a: number, b: number) => [a, b];\nexport { f as "with-dash" };\n',
      );
      const nestedDecorator = writeFixture(
        'nested-decorator.ts',
        'declare function deco(v: unknown, ctx: unknown): void;\nexport const f = (a: number, b: number) => { class C { @deco x = 1; } return [a, b, C]; };\n',
      );

      expect(await getMutatorInfo(reexport, { root: dir })).toEqual({
        numberOfParams: 1,
        isArityUnknown: true,
      });
      expect(
        await getMutatorInfo(shadowed, {
          root: dir,
          namedExport: 'customInstance',
        }),
      ).toEqual({ numberOfParams: 2 });
      expect(
        await getMutatorInfo(importEquals, {
          root: dir,
          namedExport: 'customInstance',
        }),
      ).toEqual({ numberOfParams: 1, isArityUnknown: true });
      expect(
        await getMutatorInfo(varRedecl, { root: dir, namedExport: 'f' }),
      ).toEqual({ numberOfParams: 3, requiresThirdArg: true });
      expect(await getMutatorInfo(cjsNumeric, { root: dir })).toBeUndefined();
      await expect(
        getMutatorInfo(invalidExport, { root: dir, namedExport: 'f' }),
      ).rejects.toThrow();
      expect(await getMutatorInfo(quotedDefault, { root: dir })).toEqual({
        numberOfParams: 2,
      });
      expect(
        await getMutatorInfo(quotedDash, {
          root: dir,
          namedExport: 'with-dash',
        }),
      ).toBeUndefined();
      expect(
        await getMutatorInfo(nestedDecorator, { root: dir, namedExport: 'f' }),
      ).toBeUndefined();
    });

    it('falls back to esbuild for alias, external, and export * re-exports', async () => {
      writeFixture(
        'src/helper.ts',
        'export const customInstance = (a: string, b: number, c: boolean) => [a, b, c];\n',
      );
      const aliased = writeFixture(
        'src/aliased.ts',
        "export { customInstance } from '@helper';\n",
      );
      const withScss = writeFixture(
        'src/with-scss.ts',
        "import './styles.scss';\nexport const customInstance = (a: string, b: number) => [a, b];\n",
      );
      const starReexport = writeFixture(
        'src/star.ts',
        "export * from './helper';\n",
      );
      const broken = writeFixture('src/broken.ts', 'export const x = (\n');

      expect(
        await getMutatorInfo(aliased, {
          root: dir,
          namedExport: 'customInstance',
          alias: { '@helper': './src/helper.ts' },
          external: [],
        }),
      ).toEqual({ numberOfParams: 3 });

      expect(
        await getMutatorInfo(withScss, {
          root: dir,
          namedExport: 'customInstance',
          external: ['*.scss'],
        }),
      ).toEqual({ numberOfParams: 2 });

      expect(
        await getMutatorInfo(starReexport, {
          root: dir,
          namedExport: 'customInstance',
          external: [],
        }),
      ).toEqual({ numberOfParams: 3 });

      await expect(
        getMutatorInfo(broken, { root: dir, namedExport: 'x' }),
      ).rejects.toThrow();
    });
  });
});
