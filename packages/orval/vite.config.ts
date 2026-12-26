import { definePackage } from '../vite.config.base';

export default definePackage(
  {
    // The names of the exports, which `src/plugins` is not a part of.
    entry: {
      'bin/orval': 'src/bin/orval.ts',
      bun: 'src/plugins/bun.ts',
      'content-mapper/server': 'src/content-mapper/server.ts',
      index: 'src/index.ts',
      nuxt: 'src/nuxt.ts',
      vite: 'src/plugins/vite.ts',
    },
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
