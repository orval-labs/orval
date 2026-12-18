import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeApiGenerationSnapshots } from '../../../test-utils/snapshot-testing';

// The sample's tsconfig has Workers types only, which lack `import.meta.dirname`.
const dirname = path.dirname(fileURLToPath(import.meta.url));

await describeApiGenerationSnapshots({
  dirs: [
    path.resolve(dirname, 'src', 'endpoints'),
    path.resolve(dirname, 'src', 'schemas'),
  ],
  files: [path.resolve(dirname, 'src', 'routes.ts')],
  snapshotsDir: path.resolve(dirname, '__snapshots__'),
  rootDir: path.resolve(dirname, '..', '..', '..'),
});
