import {
  compareVersions,
  getPackageVersion,
  type PackageJson,
} from '@orval/core';

export const isFakerVersionV9 = (packageJson: PackageJson) => {
  const version = getPackageVersion(packageJson, '@faker-js/faker');

  if (!version) {
    return false;
  }

  const withoutRc = version.split('-')[0];

  return compareVersions(withoutRc, '9.0.0');
};
