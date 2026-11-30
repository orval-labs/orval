import { describe, expect, it } from 'vite-plus/test';

import { generateSchemasDefinition } from '../generators/schema-definition';
import { getBody } from '../getters/body';
import { createTestContextSpec } from '../test-utils';
import {
  type OpenApiRequestBodyObject,
  type OpenApiSchemaObject,
  OutputClient,
} from '../types';
import { projectReadonlyRequests } from './request-projection';

const nodeRef = { $ref: '#/components/schemas/Node' };
const body: OpenApiRequestBodyObject = {
  required: true,
  content: { 'application/json': { schema: nodeRef } },
};
const node: OpenApiSchemaObject = {
  type: 'object',
  required: ['id', 'name'],
  properties: {
    id: { type: 'string', readOnly: true },
    name: { type: 'string' },
    child: nodeRef,
  },
};

const getContext = (client: OutputClient = OutputClient.FETCH) =>
  createTestContextSpec({
    output: { client },
    override: { useReadonly: true },
    spec: {
      components: {
        schemas: { Node: node, NodeRequest: { type: 'string' } },
      },
      paths: {
        '/node': {
          post: { requestBody: body, responses: {} },
        },
      },
    },
  });

describe('readonly request schema projection', () => {
  it('allocates a request type after a name collision without changing the parameter name', () => {
    const context = getContext();
    const projected = projectReadonlyRequests(context);
    const models = generateSchemasDefinition(
      projected.components?.schemas,
      { ...context, spec: projected },
      '',
    );
    expect(Object.keys(context.spec.components?.schemas ?? {})).toEqual([
      'Node',
      'NodeRequest',
    ]);
    expect(models.find(({ name }) => name === 'Node')?.model).toContain(
      'readonly id: string',
    );
    expect(models.find(({ name }) => name === 'NodeRequest2')?.model).toBe(
      'export interface NodeRequest2 {\n  readonly name: string;\n  readonly child?: NodeRequest2;\n}\n',
    );
    expect(
      getBody({ requestBody: body, operationName: 'createNode', context }),
    ).toMatchObject({
      originalSchema: body,
      definition: 'NodeRequest2',
      implementation: 'node',
    });
  });

  it('does not intersect a writable request with a closed readOnly-only base', () => {
    const requestBody: OpenApiRequestBodyObject = {
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/Update' } },
      },
    };
    const context = createTestContextSpec({
      override: { useReadonly: true },
      spec: {
        components: {
          schemas: {
            ServerFields: {
              type: 'object',
              required: ['id'],
              properties: { id: { type: 'number', readOnly: true } },
            },
            Update: {
              allOf: [
                { $ref: '#/components/schemas/ServerFields' },
                {
                  type: 'object',
                  required: ['name'],
                  properties: { name: { type: 'string' } },
                },
              ],
            },
          },
        },
        paths: { '/update': { put: { requestBody, responses: {} } } },
      },
    });
    const projected = projectReadonlyRequests(context);
    const models = generateSchemasDefinition(
      projected.components?.schemas,
      { ...context, spec: projected },
      '',
    );
    expect(models.find(({ name }) => name === 'UpdateRequest')?.model).toBe(
      'export type UpdateRequest = {\n  readonly name: string;\n};\n',
    );
  });

  it('provides the input model for Hono handler contexts', () => {
    const context = getContext(OutputClient.HONO);
    expect(
      getBody({ requestBody: body, operationName: 'createNode', context }),
    ).toMatchObject({ definition: 'NodeRequest2', originalSchema: body });
  });

  it('keeps the original request schema for the Zod validator client', () => {
    const context = getContext(OutputClient.ZOD);
    expect(projectReadonlyRequests(context)).toBe(context.spec);
  });

  it('omits readOnly properties reached through either a $ref or its allOf sibling', () => {
    const serverId = { $ref: '#/components/schemas/ServerId' };
    const alias = { $ref: '#/components/schemas/Alias' };
    const context = createTestContextSpec({
      override: { useReadonly: true },
      spec: {
        components: {
          schemas: {
            ServerId: { type: 'string', readOnly: true },
            Alias: alias,
            Node: {
              type: 'object',
              required: ['id', 'wrappedId', 'name'],
              properties: {
                id: { ...serverId, allOf: [{ type: 'string' }] },
                wrappedId: { ...alias, allOf: [serverId] },
                name: { type: 'string' },
              },
            },
          },
        },
        paths: { '/node': { post: { requestBody: body, responses: {} } } },
      },
    });

    const projected = projectReadonlyRequests(context);
    expect(projected.components?.schemas?.NodeRequest).toEqual({
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string' } },
    });
  });
});
