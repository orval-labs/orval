import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { OpenApiDocument } from '@orval/core';
import { expect, it } from 'vite-plus/test';

import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils';

const spec: OpenApiDocument = {
  openapi: '3.0.3',
  info: { title: 'Pets', version: '1' },
  paths: {
    '/pets/{pet-id}/{tenant}': {
      get: {
        operationId: 'getPet',
        summary: 'Get a pet',
        parameters: [
          {
            name: 'pet-id',
            in: 'path',
            required: true,
            description: 'ID of the pet to get',
            schema: { type: 'string' },
          },
          {
            name: 'tenant',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'verbose',
            in: 'query',
            description: 'Include history',
            schema: { type: 'boolean' },
          },
        ],
        responses: { '200': { description: 'OK' } },
      },
      delete: {
        operationId: 'deletePet',
        parameters: [
          {
            name: 'pet-id',
            in: 'path',
            required: true,
            description: 'ID of the pet to delete',
            schema: { type: 'string' },
          },
          {
            name: 'tenant',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: { '204': { description: 'Deleted' } },
      },
    },
  },
};

it.each([
  { httpClient: 'fetch' as const, useNamedParameters: false },
  { httpClient: 'fetch' as const, useNamedParameters: true },
  { httpClient: 'axios' as const, useNamedParameters: false },
  { httpClient: 'axios' as const, useNamedParameters: true },
])(
  'preserves path parameter descriptions with $httpClient and useNamedParameters: $useNamedParameters',
  async ({ httpClient, useNamedParameters }) => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'orval-path-docs-'));
    try {
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './client.ts',
            client: 'react-query',
            httpClient,
            override: {
              header: false,
              query: {
                version: 5,
                useGetQueryData: true,
                useSetQueryData: true,
              },
              useNamedParameters,
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const client = await readFile(path.join(workspace, 'client.ts'), 'utf8');

      expect(client).toContain('@summary Get a pet');
      expect(client).toContain('/** Include history */');
      expect(client).not.toContain('@param tenant');
      expect(client).toMatch(
        /\/\*\* @summary Get a pet \*\/\s*export const useGetGetPetQueryData = \(\) =>/,
      );
      expect(client).toMatch(
        /\/\*\* @summary Get a pet \*\/\s*export const useSetGetPetQueryData = \(\) =>/,
      );
      if (useNamedParameters) {
        expect(client).toMatch(
          /GetPetPathParameters\s*=\s*\{\s*\/\*\* ID of the pet to get \*\/\s*petId/,
        );
        expect(client).toMatch(
          /DeletePetPathParameters\s*=\s*\{\s*\/\*\* ID of the pet to delete \*\/\s*petId/,
        );
        expect(client).not.toContain('@param petId');
      } else {
        expect(client).toMatch(
          /@param petId ID of the pet to get\n\s*\*\/\s*export const getPet\b/,
        );
        expect(client).toMatch(
          /@param petId ID of the pet to get\n\s*\*\/\s*export function useGetPet\b/,
        );
        expect(client).toMatch(
          /DeletePetMutationVariables\s*=\s*\{\s*\/\*\* ID of the pet to delete \*\/\s*petId/,
        );
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
);
