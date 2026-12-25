import type { OpenApiDocument } from '@orval/core';
import { expect, it, vi } from 'vite-plus/test';

vi.mock('./utils/options', () => {
  throw new Error('Unexpected import of option normalization');
});

it('loads config helpers without loading option normalization', async () => {
  const { defineConfig, defineTransformer } = await import('./index');
  const config = { pets: { input: 'pets.yaml', output: 'pets.ts' } };
  const transform = (spec: OpenApiDocument) => spec;

  expect(defineConfig(config)).toBe(config);
  expect(defineTransformer(transform)).toBe(transform);
});
