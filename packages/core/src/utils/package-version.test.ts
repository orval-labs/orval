import { describe, expect, it } from 'vite-plus/test';

import { getPackageVersion, hasPackageVersionAtLeast } from './package-version';

describe('getPackageVersion', () => {
  it('prefers the installed version, then the declared ones in order', () => {
    expect(
      getPackageVersion(
        {
          dependencies: { a: '^1.0.0' },
          resolvedVersions: { a: '1.2.3' },
        },
        'a',
      ),
    ).toBe('1.2.3');
    expect(
      getPackageVersion(
        { devDependencies: { a: '^2.0.0' }, peerDependencies: { a: '>=1' } },
        'a',
      ),
    ).toBe('^2.0.0');
    expect(getPackageVersion({ peerDependencies: { a: '>=1' } }, 'a')).toBe(
      '>=1',
    );
  });

  it('is undefined when the package is not named', () => {
    expect(getPackageVersion(undefined, 'a')).toBeUndefined();
    expect(getPackageVersion({ dependencies: { b: '1.0.0' } }, 'a')).toBe(
      undefined,
    );
  });
});

describe('hasPackageVersionAtLeast', () => {
  it('compares the installed version first', () => {
    expect(
      hasPackageVersionAtLeast(
        {
          dependencies: { valibot: '^1.0.0' },
          resolvedVersions: { valibot: '1.5.0' },
        },
        'valibot',
        '1.5.0',
      ),
    ).toBe(true);
    expect(
      hasPackageVersionAtLeast(
        { resolvedVersions: { valibot: '1.4.0' } },
        'valibot',
        '1.5.0',
      ),
    ).toBe(false);
  });

  it('reads the lower bound of a declared range', () => {
    const check = (range: string) =>
      hasPackageVersionAtLeast(
        { devDependencies: { valibot: range } },
        'valibot',
        '1.5.0',
      );
    expect(check('^1.5.0')).toBe(true);
    expect(check('>=1.6.0 <2')).toBe(true);
    expect(check('npm:valibot@~1.5.1')).toBe(true);
    expect(check('^1.4.0')).toBe(false);
    expect(check('1.5.0-rc.1')).toBe(false);
  });

  it('reads a partial version as its lowest match', () => {
    const check = (range: string) =>
      hasPackageVersionAtLeast(
        { devDependencies: { valibot: range } },
        'valibot',
        '1.5.0',
      );
    expect(check('^2')).toBe(true);
    expect(check('1.5')).toBe(true);
    expect(check('~1.5.x')).toBe(true);
    expect(check('>=2 <3')).toBe(true);
    expect(check('^1')).toBe(false);
    expect(check('1.x')).toBe(false);
    expect(check('*')).toBe(undefined);
  });

  it('is undefined when the version cannot be read', () => {
    expect(hasPackageVersionAtLeast(undefined, 'valibot', '1.5.0')).toBe(
      undefined,
    );
    expect(hasPackageVersionAtLeast({}, 'valibot', '1.5.0')).toBe(undefined);
    expect(
      hasPackageVersionAtLeast(
        { dependencies: { valibot: 'workspace:*' } },
        'valibot',
        '1.5.0',
      ),
    ).toBe(undefined);
  });
});
