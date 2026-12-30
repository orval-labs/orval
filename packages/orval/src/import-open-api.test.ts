import path from 'node:path';

import type { OpenApiDocument } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import { importOpenApi } from './import-open-api';
import { normalizeOptions } from './utils/options';

describe('importOpenApi request projection', () => {
  it('uses the original shape for a response pointing into a projected request body', async () => {
    const spec: OpenApiDocument = {
      openapi: '3.1.0',
      info: { title: 'Shared schema pointer', version: '1' },
      paths: {
        '/draft': {
          post: {
            operationId: 'createDraft',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['id', 'name'],
                    properties: {
                      id: { type: 'string', readOnly: true },
                      name: { type: 'string' },
                    },
                  },
                },
              },
            },
            responses: { '200': { $ref: '#/components/responses/Draft' } },
          },
        },
      },
      components: {
        schemas: {
          SavedDraft: {
            $ref: '#/paths/~1draft/post/requestBody/content/application~1json/schema',
          },
        },
        responses: {
          Draft: {
            description: 'Saved draft',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/paths/~1draft/post/requestBody/content/application~1json/schema',
                },
              },
            },
          },
        },
      },
    };
    const workspace = process.cwd();
    const target = path.resolve(workspace, 'client.ts');
    const { input, output } = await normalizeOptions(
      {
        input: { target: spec },
        output: { target, client: 'fetch', override: { useReadonly: true } },
      },
      workspace,
    );

    const builder = await importOpenApi({
      spec,
      input,
      output,
      target,
      workspace,
    });
    const body = builder.verbOptions.createDraft.body;
    expect(body.schemas.map(({ model }) => model).join('\n')).toContain(
      'readonly name: string',
    );
    expect(body.schemas.map(({ model }) => model).join('\n')).not.toContain(
      'readonly id: string',
    );
    expect(
      builder.schemas.find(({ name }) => name === 'SavedDraft')?.model,
    ).toContain('readonly id: string');
    expect(
      builder.schemas.find(({ name }) => name === 'DraftResponse')?.model,
    ).toContain('export type DraftResponse = Schema;');
    expect(
      builder.schemas.find(({ name }) => name === 'Schema')?.model,
    ).toContain('readonly id: string');
  });

  it('reports a schema and a response that resolve to the same export name (#5118)', async () => {
    const spec: OpenApiDocument = {
      openapi: '3.1.0',
      info: { title: 'Collision', version: '1' },
      paths: {},
      components: {
        schemas: {
          PetResponse: {
            type: 'object',
            properties: { sha: { type: 'string' } },
          },
        },
        responses: {
          Pet: {
            description: 'ok',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { msg: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    };
    const workspace = process.cwd();
    const target = path.resolve(workspace, 'client.ts');
    const { input, output } = await normalizeOptions(
      { input: { target: spec }, output: { target, client: 'fetch' } },
      workspace,
    );

    await expect(
      importOpenApi({ spec, input, output, target, workspace }),
    ).rejects.toThrow(
      'components.schemas.PetResponse and components.responses.Pet both resolve to the export name "PetResponse"',
    );
  });

  it('reports a collision when the suffixes contain whitespace (#5118)', async () => {
    const spec: OpenApiDocument = {
      openapi: '3.1.0',
      info: { title: 'Collision', version: '1' },
      paths: {},
      components: {
        schemas: { Pet: { type: 'object' } },
        responses: { Pet: { description: 'ok' } },
      },
    };
    const workspace = process.cwd();
    const target = path.resolve(workspace, 'client.ts');
    const { input, output } = await normalizeOptions(
      {
        input: { target: spec },
        output: {
          target,
          client: 'fetch',
          override: {
            components: {
              schemas: { suffix: ' Response' },
              responses: { suffix: ' Response' },
            },
          },
        },
      },
      workspace,
    );

    await expect(
      importOpenApi({ spec, input, output, target, workspace }),
    ).rejects.toThrow(
      'components.schemas.Pet and components.responses.Pet both resolve to the export name "Pet_Response"',
    );
  });
});
