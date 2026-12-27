import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import type { PackageJson } from '../types';
import {
  resolveInstalledVersion,
  resolveInstalledVersions,
} from './resolve-version';

const projectDir = path.join(import.meta.dirname, '../..');

describe('resolveInstalledVersion', () => {
  it('resolves version for package with direct package.json access', () => {
    const version = resolveInstalledVersion('typescript', projectDir);
    expect(version).toBeDefined();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('resolves version for package with exports field blocking', () => {
    const version = resolveInstalledVersion(
      '@scalar/openapi-types',
      projectDir,
    );
    expect(version).toBeDefined();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('returns undefined for non-installed package', () => {
    const version = resolveInstalledVersion('nonexistent-pkg-xyz', projectDir);
    expect(version).toBeUndefined();
  });

  it('resolves scoped package', () => {
    const version = resolveInstalledVersion('@faker-js/faker', projectDir);
    expect(version).toBeDefined();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('does not throw for any failure case', () => {
    expect(() =>
      resolveInstalledVersion('nonexistent-pkg-xyz', projectDir),
    ).not.toThrow();
    expect(() =>
      resolveInstalledVersion('another-fake-package', '/nonexistent/path'),
    ).not.toThrow();
  });
});

describe('resolveInstalledVersions', () => {
  it('batch resolves from PackageJson-shaped object', () => {
    const packageJson: PackageJson = {
      dependencies: {
        typescript: 'catalog:',
        '@scalar/openapi-types': 'catalog:',
      },
      devDependencies: { 'nonexistent-pkg-xyz': '*' },
    };
    const result = resolveInstalledVersions(packageJson, projectDir);
    expect(result).toHaveProperty('typescript');
    expect(result).toHaveProperty('@scalar/openapi-types');
    expect(result).not.toHaveProperty('nonexistent-pkg-xyz');
    expect(result.typescript).toMatch(/^\d+\.\d+\.\d+/);
    expect(result['@scalar/openapi-types']).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('resolves installed typescript and faker when not declared', () => {
    const result = resolveInstalledVersions({}, projectDir);
    expect(Object.keys(result).sort()).toEqual([
      '@faker-js/faker',
      'typescript',
    ]);
    expect(result.typescript).toMatch(/^\d+\.\d+\.\d+/);
    expect(result['@faker-js/faker']).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('resolves Angular from a parent workspace when the package does not declare it', () => {
    const dir = path.join(projectDir, '../../samples/angular-app/src');
    expect(resolveInstalledVersions({}, dir)['@angular/core']).toMatch(
      /^\d+\.\d+\.\d+/,
    );
  });

  it('returns empty object when nothing resolves', () => {
    const result = resolveInstalledVersions({}, '/nonexistent/path');
    expect(result).toEqual({});
  });

  it('deduplicates packages appearing in multiple dependency groups', () => {
    const packageJson: PackageJson = {
      dependencies: { typescript: 'catalog:' },
      devDependencies: { typescript: 'catalog:' },
    };
    const result = resolveInstalledVersions(packageJson, projectDir);
    const keys = Object.keys(result).filter((k) => k === 'typescript');
    expect(keys).toHaveLength(1);
    expect(result.typescript).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('PackageJson type', () => {
  it('accepts resolvedVersions field', () => {
    const pkg: PackageJson = {
      dependencies: {},
      resolvedVersions: { vitest: '4.0.16' },
    };
    expect(pkg.resolvedVersions).toBeDefined();
    expect(pkg.resolvedVersions?.vitest).toBe('4.0.16');
  });
});
