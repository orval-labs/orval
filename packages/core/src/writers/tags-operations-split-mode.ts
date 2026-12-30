import type { WriteModeProps } from '../types';
import { writeTagsOperations } from './tags-operations-shared';

/**
 * `tags-operations-split` mode: two files per operation, nested under a
 * per-tag directory (`<dir>/<tag>/<operation><ext>` for the runtime
 * implementation, `<dir>/<tag>/<operation>.schemas<ext>` for the component
 * schemas that operation's implementation references), plus a per-tag
 * barrel (`<dir>/<tag>/index<ext>`) re-exporting every operation's runtime
 * file so existing `import from '<build>/<tag>'`-style imports keep working.
 */
export function writeTagsOperationsSplitMode(
  props: WriteModeProps,
): Promise<string[]> {
  return writeTagsOperations(props, {
    mode: 'tags-operations-split',
    splitOperationSchemas: true,
  });
}
