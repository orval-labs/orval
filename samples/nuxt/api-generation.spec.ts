import path from 'node:path';
import { describeApiGenerationSnapshots } from '../../test-utils/snapshot-testing';

// Two projects without `output.target`: each goes to `app/gen/<project name>`.
await describeApiGenerationSnapshots({
  dirs: [
    path.resolve(import.meta.dirname, 'app', 'gen', 'pets'),
    path.resolve(import.meta.dirname, 'app', 'gen', 'account'),
  ],
  snapshotsDir: path.resolve(import.meta.dirname, '__snapshots__'),
  rootDir: path.resolve(import.meta.dirname, '..', '..'),
});
