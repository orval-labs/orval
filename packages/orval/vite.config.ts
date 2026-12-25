import { definePackage } from '../vite.config.base';

export default definePackage(
  {
    entry: [
      'src/bin/orval.ts',
      'src/content-mapper/server.ts',
      'src/index.ts',
      'src/nuxt.ts',
      'src/vite.ts',
    ],
  },
  {},
  [
    { pattern: 'skills/**', base: 'workspace' },
    { pattern: '.claude-plugin/**', base: 'workspace' },
    { pattern: '.devcontainer/Dockerfile', base: 'workspace' },
    { pattern: 'package.json', base: 'workspace' },
    { pattern: 'tests/configs/**', base: 'workspace' },
    { pattern: 'tests/package.json', base: 'workspace' },
    { pattern: 'tests/api-generation.spec.ts', base: 'workspace' },
  ],
);
