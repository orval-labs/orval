import { DefaultTag, type NormalizedOperationOptions } from '../types';
import { kebab } from './case';

/**
 * Canonical bucket key for a single OpenAPI tag.
 *
 * In `tags` / `tags-split` mode operations are routed into files by their first
 * tag. This function is the **single source of truth** for turning a tag (or a
 * missing tag) into the key that identifies that file bucket. Every place that
 * groups operations by tag, derives a per-tag file/directory name, or checks
 * whether an operation belongs to a tag MUST go through here so that the
 * "build the key" side and the "look the key up" side can never disagree.
 *
 * Use the key as-is for lookups. A second pass can change it: `Pets '/mine'`
 * becomes `pets--mine`, then `pets-mine`.
 *
 * Missing or empty tags map to the implicit {@link DefaultTag} bucket.
 */
export function getTagKey(tag?: string): string {
  const normalizedTag = tag?.trim();
  return kebab(normalizedTag ? normalizedTag : DefaultTag);
}

/**
 * Canonical bucket key for an operation, derived from its primary (first) tag.
 *
 * Untagged operations resolve to the {@link DefaultTag} bucket.
 */
export function getOperationTagKey(operation: { tags: string[] }): string {
  return getTagKey(operation.tags[0]);
}

/**
 * Whether an operation belongs to the given tag bucket.
 *
 * Both sides are treated as raw tags and normalised through {@link getTagKey}.
 * An absent (`undefined`) `tagKey` matches every operation; an empty or
 * whitespace-only `tagKey` matches the {@link DefaultTag} bucket.
 *
 * Prefer this over hand-rolling `operation.tags[0] === tagKey`: a raw tag
 * compared against a canonical key silently fails for multi-word/acronym tags.
 */
export function isOperationInTagBucket(
  operation: { tags: string[] },
  tagKey?: string,
): boolean {
  if (tagKey == null) return true;
  return getOperationTagKey(operation) === getTagKey(tagKey);
}

/**
 * The `override.tags` entry that applies to a tag bucket.
 *
 * `tagKey` must be the canonical bucket key from {@link getOperationTagKey},
 * so it is compared as-is: canonicalizing it again would map the empty key of
 * a punctuation-only tag (`-`) to the `default` bucket. Config keys are written
 * the way the tag appears in the spec (`Admin Users`), so only they go through
 * {@link getTagKey}. For the Angular client in tag modes, option normalization
 * rejects configs where two keys resolve to the same bucket, so the match does
 * not depend on key order.
 */
export function getTagOverride(
  tags: Record<string, NormalizedOperationOptions | undefined>,
  tagKey: string,
): NormalizedOperationOptions | undefined {
  return Object.entries(tags).find(([key]) => getTagKey(key) === tagKey)?.[1];
}
