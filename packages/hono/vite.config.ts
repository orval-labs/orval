import { readFileSync } from 'node:fs';

import { mergeConfig } from 'vite-plus';

import { definePackage } from '../vite.config.base';

// Keep the TypeScript template with the generator when consumers bundle it.
const define = {
  ZVALIDATOR_SOURCE: JSON.stringify(
    readFileSync(new URL('./src/zValidator.ts', import.meta.url), 'utf8'),
  ),
};

// Pack builds the package; Vitest runs the source through Vite.
export default mergeConfig(definePackage({ define }), { define });
