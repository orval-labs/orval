import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeApiGenerationSnapshots } from '../../../test-utils/snapshot-testing';

// The sample's tsconfig has Workers types only, which lack `import.meta.dirname`.
const dirname = path.dirname(fileURLToPath(import.meta.url));

await describeApiGenerationSnapshots({
  dirs: [path.resolve(dirname, 'src', 'handlers')],
  files: [
    path.resolve(dirname, 'src', 'petstore.ts'),
    path.resolve(dirname, 'src', 'petstore.context.ts'),
    path.resolve(dirname, 'src', 'petstore.schemas.ts'),
    path.resolve(dirname, 'src', 'petstore.validator.ts'),
    path.resolve(dirname, 'src', 'petstore.zod.ts'),
  ],
  snapshotsDir: path.resolve(dirname, '__snapshots__'),
  rootDir: path.resolve(dirname, '..', '..', '..'),
});
