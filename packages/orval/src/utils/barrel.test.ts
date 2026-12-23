import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  collectOutdatedGeneratedFiles,
  createGeneratedFileCheck,
  withGeneratedFileCheck,
  withGeneratedFileTransform,
} from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  readReExportSpecifiers,
  reconcileWorkspaceBarrel,
  reconcileZodBarrel,
  reExportSpecifierExists,
} from './barrel';

describe('reExportSpecifierExists', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'orval-barrel-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function write(relativePath: string): Promise<void> {
    const absolute = path.join(dir, relativePath);
    await fs.promises.mkdir(path.dirname(absolute), { recursive: true });
    await fs.promises.writeFile(absolute, '');
  }

  async function probe(specifier: string): Promise<boolean> {
    const indexFile = path.join(dir, 'index.ts');
    return reExportSpecifierExists(indexFile, specifier, '.ts', '.js');
  }

  it('resolves a direct file', async () => {
    await write('foo.ts');
    await expect(probe('./foo')).resolves.toBe(true);
  });

  it('resolves an index file inside a directory', async () => {
    await write('foo/index.ts');
    await expect(probe('./foo')).resolves.toBe(true);
  });

  it('resolves an ESM import extension swapped for the file extension', async () => {
    await write('foo.ts');
    await expect(probe('./foo.js')).resolves.toBe(true);
  });

  it('returns false when no candidate exists', async () => {
    await expect(probe('./missing')).resolves.toBe(false);
  });

  it('short-circuits for bare package specifiers without a filesystem probe', async () => {
    await expect(probe('some-external-package')).resolves.toBe(true);
  });
});

describe('reconcileWorkspaceBarrel', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'orval-barrel-'));
    await fs.promises.writeFile(path.join(dir, 'api.ts'), '');
    await fs.promises.writeFile(path.join(dir, 'petstore.openapi.yaml'), '');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const reconcile = () =>
    reconcileWorkspaceBarrel(
      path.join(dir, 'index.ts'),
      ['./api', './petstore.openapi.yaml'],
      '.ts',
      '',
      new Set(),
      new Set(['./petstore.openapi.yaml']),
    );

  it('writes type-only specifiers as `export type *`, once', async () => {
    await reconcile();
    await reconcile();

    await expect(
      fs.promises.readFile(path.join(dir, 'index.ts'), 'utf8'),
    ).resolves.toBe(
      "export * from './api';\nexport type * from './petstore.openapi.yaml';\n",
    );
  });

  it('records an unchanged barrel in a check', async () => {
    await reconcile();
    const indexFile = path.join(dir, 'index.ts');
    const before = await fs.promises.readFile(indexFile, 'utf8');

    const check = createGeneratedFileCheck();
    check.obsoleteCandidates.add(indexFile);
    await withGeneratedFileCheck(check, reconcile);

    expect(check.files.get(path.resolve(indexFile))).toBe(before);
    await expect(collectOutdatedGeneratedFiles(check)).resolves.toEqual([]);
  });

  it('formats an unchanged barrel, so a check agrees with the run', async () => {
    const indexFile = path.join(dir, 'index.ts');
    await fs.promises.writeFile(
      indexFile,
      "export * from './api';\nexport type * from './petstore.openapi.yaml';\n",
    );
    const doubleQuotes = (_: string, content: string) =>
      Promise.resolve(content.replaceAll("'", '"'));

    await withGeneratedFileTransform(doubleQuotes, reconcile);
    await expect(fs.promises.readFile(indexFile, 'utf8')).resolves.toBe(
      'export * from "./api";\nexport type * from "./petstore.openapi.yaml";\n',
    );

    const check = createGeneratedFileCheck();
    check.obsoleteCandidates.add(indexFile);
    await withGeneratedFileCheck(check, () =>
      withGeneratedFileTransform(doubleQuotes, reconcile),
    );
    await expect(collectOutdatedGeneratedFiles(check)).resolves.toEqual([]);
  });

  it('leaves an unchanged barrel untouched outside a check', async () => {
    await reconcile();
    const indexFile = path.join(dir, 'index.ts');
    const past = new Date('2020-01-01T00:00:00Z');
    await fs.promises.utimes(indexFile, past, past);

    await reconcile();

    const { mtimeMs } = await fs.promises.stat(indexFile);
    expect(mtimeMs).toBe(past.getTime());
  });

  it('rewrites an `export *` of a type-only specifier', async () => {
    // Another project's type-only export stays as it is.
    await fs.promises.writeFile(path.join(dir, 'other.yaml'), '');
    await fs.promises.writeFile(
      path.join(dir, 'index.ts'),
      "export * from './petstore.openapi.yaml';\nexport type * from './other.yaml';\n",
    );
    await reconcile();

    await expect(
      fs.promises.readFile(path.join(dir, 'index.ts'), 'utf8'),
    ).resolves.toBe(
      "export type * from './petstore.openapi.yaml';\nexport type * from './other.yaml';\nexport * from './api';\n",
    );
  });

  it('rewrites an `export type *` of a generated value specifier', async () => {
    await fs.promises.writeFile(path.join(dir, 'petstore.openapi.yaml'), '');
    await fs.promises.writeFile(
      path.join(dir, 'index.ts'),
      "export type * from './petstore.openapi.yaml';\n",
    );
    await reconcileWorkspaceBarrel(
      path.join(dir, 'index.ts'),
      ['./petstore.openapi.yaml'],
      '.ts',
      '',
    );

    await expect(
      fs.promises.readFile(path.join(dir, 'index.ts'), 'utf8'),
    ).resolves.toBe("export * from './petstore.openapi.yaml';\n");
  });

  it('reads `export type *` lines', () => {
    expect(
      readReExportSpecifiers("export type * from './petstore.openapi.yaml';"),
    ).toEqual(new Set(['./petstore.openapi.yaml']));
  });
});

describe('reconcileZodBarrel', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'orval-barrel-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('records an unchanged barrel in a check', async () => {
    const indexFile = path.join(dir, 'index.zod.ts');
    const reconcile = () =>
      reconcileZodBarrel(indexFile, ['./pets.zod'], '// header', true);
    await reconcile();
    const before = await fs.promises.readFile(indexFile, 'utf8');

    const check = createGeneratedFileCheck();
    check.obsoleteCandidates.add(indexFile);
    await withGeneratedFileCheck(check, reconcile);

    expect(check.files.get(path.resolve(indexFile))).toBe(before);
    await expect(collectOutdatedGeneratedFiles(check)).resolves.toEqual([]);
  });

  it('leaves an unchanged barrel untouched outside a check', async () => {
    const indexFile = path.join(dir, 'index.zod.ts');
    const reconcile = () =>
      reconcileZodBarrel(indexFile, ['./pets.zod'], '// header', true);
    await reconcile();
    const past = new Date('2020-01-01T00:00:00Z');
    await fs.promises.utimes(indexFile, past, past);

    await reconcile();

    const { mtimeMs } = await fs.promises.stat(indexFile);
    expect(mtimeMs).toBe(past.getTime());
  });
});
