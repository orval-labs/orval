import type { ConfigExternal, InputTransformerFn } from '@orval/core';

export type { Options } from '@orval/core';
export * from '@orval/core';
export type { ZodParamsContext } from '@orval/zod';

/**
 * Type helper to make it easier to use orval.config.ts
 * accepts a direct {@link ConfigExternal} object.
 */
export function defineConfig(options: ConfigExternal): ConfigExternal {
  return options;
}

/**
 * Type helper to make it easier to write input transformers.
 * accepts a direct {@link InputTransformerFn} function.
 */
export function defineTransformer(
  transformer: InputTransformerFn,
): InputTransformerFn {
  return transformer;
}

// Preserve the public `generate` exports without making config-only imports
// pay for the generator, parser, and writer dependency graph upfront.
export const generate = (
  ...args: Parameters<typeof import('./generate').generate>
) => import('./generate').then(({ generate }) => generate(...args));

export const generateContentMapperOutput = (
  ...args: Parameters<
    typeof import('./content-mapper/generate').generateContentMapperOutput
  >
) =>
  import('./content-mapper/generate').then(({ generateContentMapperOutput }) =>
    generateContentMapperOutput(...args),
  );

export default generate;
