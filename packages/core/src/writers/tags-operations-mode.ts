import type { WriteModeProps } from '../types';
import { writeTagsOperations } from './tags-operations-shared';

export {
  assertClientSupportsTagsOperations,
  assertNoFetchFactoryInjection,
} from './tags-operations-shared';

/**
 * `tags-operations` mode: one file per operation, nested under a per-tag
 * directory (`<dir>/<tag>/<operation><ext>`), each containing both the
 * operation's types and its runtime implementation. A per-tag barrel
 * (`<dir>/<tag>/index<ext>`) re-exports every operation file so existing
 * `import from '<build>/<tag>'`-style imports keep working.
 */
export function writeTagsOperationsMode(
  props: WriteModeProps,
): Promise<string[]> {
  return writeTagsOperations(props, { mode: 'tags-operations' });
}
