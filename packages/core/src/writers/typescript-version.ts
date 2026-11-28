import type { PackageJson } from '../types';
import { compareVersions, getPackageVersion } from '../utils';

const getTypeScriptVersion = (packageJson?: PackageJson): string =>
  getPackageVersion(packageJson, 'typescript') ?? '4.4.0';

export const hasTypeScriptAwaitedType = (packageJson?: PackageJson) =>
  compareVersions(getTypeScriptVersion(packageJson), '4.5.0');
