import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { generateMutator } from './mutator';

describe('generateMutator', () => {
  it('inspects ESM-only package mutators from the workspace', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'orval-mutator-'));

    try {
      const output = path.join(workspace, 'generated', 'client.ts');
      const packageDir = path.join(
        workspace,
        'node_modules',
        '@acme',
        'esm-mutator',
      );

      await mkdir(packageDir, { recursive: true });
      await writeFile(
        path.join(packageDir, 'package.json'),
        JSON.stringify({
          name: '@acme/esm-mutator',
          type: 'module',
          exports: {
            './fetch': {
              import: './fetch.js',
            },
          },
        }),
      );
      await writeFile(
        path.join(packageDir, 'fetch.js'),
        'export const customInstance = (config, options) => config;\n',
      );

      const mutator = await generateMutator({
        output,
        name: 'client',
        workspace,
        mutator: {
          path: '@acme/esm-mutator/fetch',
          name: 'customInstance',
          default: false,
          useHooks: false,
        },
      });

      expect(mutator).toMatchObject({
        path: '@acme/esm-mutator/fetch',
        name: 'customInstance',
        hasSecondArg: true,
        useHooks: false,
      });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('uses resolved package files for inspection and keeps the package import', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'orval-mutator-'));

    try {
      const output = path.join(workspace, 'generated', 'client.ts');
      const packageDir = path.join(
        workspace,
        'node_modules',
        '@acme',
        'orval-mutator',
      );
      const resolvedPath = path.join(packageDir, 'fetch.js');

      await mkdir(packageDir, { recursive: true });
      await writeFile(
        resolvedPath,
        'export const customInstance = (config, options) => config;\n',
      );

      const mutator = await generateMutator({
        output,
        name: 'client',
        workspace,
        mutator: {
          path: '@acme/orval-mutator/fetch',
          resolvedPath,
          name: 'customInstance',
          default: false,
        },
      });

      expect(mutator).toMatchObject({
        path: '@acme/orval-mutator/fetch',
        name: 'customInstance',
        hasSecondArg: true,
      });
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  describe('when the arity cannot be read', () => {
    const generate = async (
      source: string,
      contractNumberOfParams?: number,
    ) => {
      const workspace = await mkdtemp(path.join(os.tmpdir(), 'orval-mutator-'));

      try {
        const mutatorPath = path.join(workspace, 'mutator.ts');
        await writeFile(mutatorPath, source);

        return await generateMutator({
          output: path.join(workspace, 'generated', 'client.ts'),
          name: 'client',
          workspace,
          contractNumberOfParams,
          mutator: {
            path: mutatorPath,
            name: 'customFetch',
            default: false,
            useHooks: false,
          },
        });
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    };

    const factoryMutator =
      'const createClient = (baseUrl: string) => (url: string, options?: RequestInit) => fetch(baseUrl + url, options);\n' +
      "export const customFetch = createClient('https://api.example.com');\n";

    it('assumes the single-arg contract by default', async () => {
      expect(await generate(factoryMutator)).toMatchObject({
        hasSecondArg: false,
      });
    });

    it("assumes the client's contract when one is given", async () => {
      expect(await generate(factoryMutator, 2)).toMatchObject({
        hasSecondArg: true,
        hasThirdArg: false,
        isHook: false,
      });
    });

    it('keeps a readable arity over the contract', async () => {
      expect(
        await generate(
          'export const customFetch = (url: string) => fetch(url);\n',
          2,
        ),
      ).toMatchObject({ hasSecondArg: false });
    });
  });
});
