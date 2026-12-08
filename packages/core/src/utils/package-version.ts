import type { PackageJson } from '../types';
import { compareVersions } from './compare-version';

const getDeclaredVersion = (
  packageJson: PackageJson | undefined,
  name: string,
) =>
  packageJson?.dependencies?.[name] ??
  packageJson?.devDependencies?.[name] ??
  packageJson?.peerDependencies?.[name];

/**
 * The version of `name` the project uses: the installed version
 * (`resolvedVersions`) when known, else the range it declares in
 * `dependencies`, `devDependencies` or `peerDependencies`.
 */
export const getPackageVersion = (
  packageJson: PackageJson | undefined,
  name: string,
): string | undefined =>
  packageJson?.resolvedVersions?.[name] ??
  getDeclaredVersion(packageJson, name);

// A declared range whose every match is at least its own version: a version
// or `^`/`~`/`>=`/`=` followed by one, optionally capped by an upper bound
// (`>=4.3.0 <5`). A partial version counts from its missing parts as 0 (`^4`,
// `4.2`, `4.x` -> `4.0.0`, `4.2.0`, `4.0.0`). An npm alias (`npm:zod@^4.2.0`)
// is unwrapped first. Anything else (`<5`, `>4.1.0`, `||`, hyphen ranges,
// `workspace:*`, dist-tags) has no lower bound that can be read off it.
const LOWER_BOUNDED_RANGE =
  /^(?:\^|~|>=|=)?\s*v?(\d+)(?:\.(\d+)(?:\.(\d+)(-[\w.]+)?|\.[xX*])?|\.[xX*](?:\.[xX*])?)?(?:\s+<=?\s*v?\d[\w.]*)?$/;

const getRangeLowerBound = (range: string) => {
  const match = LOWER_BOUNDED_RANGE.exec(
    range.trim().replace(/^npm:(?:@[^/]+\/)?[^@]+@/, ''),
  );
  if (!match) {
    return undefined;
  }
  const [, major, minor = '0', patch = '0', prerelease = ''] = match;
  return `${major}.${minor}.${patch}${prerelease}`;
};

/**
 * Whether the version of `name` the project can run is at least `minimum`:
 * the installed version when known, else the lower bound of the declared
 * range. `undefined` when neither can be read. The prerelease suffix is kept,
 * so a canary build of the minimum stays below it.
 */
export const hasPackageVersionAtLeast = (
  packageJson: PackageJson | undefined,
  name: string,
  minimum: string,
): boolean | undefined => {
  if (!packageJson) {
    return undefined;
  }

  const version =
    packageJson.resolvedVersions?.[name] ??
    getRangeLowerBound(getDeclaredVersion(packageJson, name) ?? '');

  if (!version) {
    return undefined;
  }

  try {
    return compareVersions(version, minimum);
  } catch {
    return undefined;
  }
};
