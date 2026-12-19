import { readFile } from 'node:fs/promises';

import { definePackage } from '../vite.config.base';

export default definePackage({
  // vp pack runs Rolldown without Vite's ?raw loader.
  plugins: [
    {
      name: 'hono-raw',
      async load(id) {
        const [file, query] = id.split('?');
        if (query !== 'raw') return;
        this.addWatchFile(file);
        return { code: await readFile(file, 'utf8'), moduleType: 'text' };
      },
    },
  ],
});
