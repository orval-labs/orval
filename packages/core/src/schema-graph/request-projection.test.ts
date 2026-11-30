import { describe, expect, it } from 'vite-plus/test';

import { generateComponentDefinition } from '../generators/component-definition';
import { generateParameterDefinition } from '../generators/parameter-definition';
import { generateSchemasDefinition } from '../generators/schema-definition';
import { getBody } from '../getters/body';
import { createTestContextSpec } from '../test-utils';
import {
  type OpenApiRequestBodyObject,
  type OpenApiSchemaObject,
  OutputClient,
} from '../types';
import { createSchemaOutputPlan } from '../writers/schema-output-plan';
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

  it('reserves generated response, request body, and parameter names', () => {
    const context = createTestContextSpec({
      override: {
        useReadonly: true,
        components: {
          schemas: { prefix: 'Api_', suffix: 'Dto' },
          responses: { prefix: 'Api_@', suffix: 'RequestDto' },
          requestBodies: { prefix: 'Api_', suffix: 'Dto' },
          parameters: { prefix: 'API_', suffix: 'Dto' },
        },
      },
      spec: {
        components: {
          schemas: { Node: node },
          responses: { node: { description: 'Existing response model' } },
          requestBodies: { 'node-request2': body },
          parameters: {
            'node-request3': {
              in: 'query',
              name: 'mode',
              schema: { type: 'string' },
            },
          },
        },
        paths: { '/node': { post: { requestBody: body, responses: {} } } },
      },
    });
    const projected = projectReadonlyRequests(context);
    const modelContext = { ...context, spec: projected };
    const { schemas, responses, requestBodies, parameters } =
      context.output.override.components;
    const models = generateSchemasDefinition(
      projected.components?.schemas,
      modelContext,
      schemas.suffix,
      undefined,
      schemas.prefix,
    );
    const otherModels = [
      ...generateComponentDefinition(
        context.spec.components?.responses,
        context,
        responses.suffix,
        responses.prefix,
      ),
      ...generateComponentDefinition(
        projected.components?.requestBodies,
        modelContext,
        requestBodies.suffix,
        requestBodies.prefix,
      ),
      ...generateParameterDefinition(
        context.spec.components?.parameters,
        context,
        parameters.suffix,
        parameters.prefix,
      ),
    ];
    expect([...models, ...otherModels].map(({ name }) => name)).toEqual([
      'Api_NodeDto',
      'Api_NodeRequest4Dto',
      'Api_NodeRequestDto',
      'Api_NodeRequest2Dto',
      'API_NodeRequest3Dto',
    ]);
    expect(models[1].model).toBe(
      'export interface Api_NodeRequest4Dto {\n  readonly name: string;\n  readonly child?: Api_NodeRequest4Dto;\n}\n',
    );
    expect(otherModels[1].model).toBe(
      'export type Api_NodeRequest2Dto = Api_NodeRequest4Dto;\n',
    );
    expect(
      getBody({ requestBody: body, operationName: 'createNode', context }),
    ).toMatchObject({ definition: 'Api_NodeRequest4Dto' });
    expect(
      createSchemaOutputPlan({
        basePath: '/test/models',
        schemas: [...models, ...otherModels],
        routes: { default: '.' },
        namingConvention: context.output.namingConvention,
        fileExtension: '.ts',
        indexFiles: false,
      }).canonicalSchemas,
    ).toHaveLength(5);
  });

  it('reuses allocated enum names after schema collisions and array-item affixes', () => {
    const mode: OpenApiSchemaObject = {
      type: 'string',
      enum: ['fast', 'slow'],
    };
    const context = createTestContextSpec({
      override: {
        useReadonly: true,
        enumGenerationType: 'enum',
        components: { schemas: { itemPrefix: 'Item', itemSuffix: 'Value' } },
      },
      spec: {
        components: {
          schemas: {
            Node: {
              type: 'object',
              properties: {
                id: { type: 'string', readOnly: true },
                mode,
                otherMode: mode,
                levels: {
                  type: 'array',
                  items: {
                    type: ['string', 'null'],
                    enum: ['high', 'low', null],
                  },
                },
              },
            },
            NodeMode: { type: 'number' },
          },
        },
        paths: { '/node': { post: { requestBody: body, responses: {} } } },
      },
    });
    const projected = projectReadonlyRequests(context);
    const models = generateSchemasDefinition(
      projected.components?.schemas,
      { ...context, spec: projected },
      '',
    );
    expect(
      models.filter(({ kind }) => kind === 'enum').map(({ name }) => name),
    ).toEqual(['NodeModeProperty', 'NodeOtherMode', 'ItemNodeLevelsValue']);
    const request = models.find(({ name }) => name === 'NodeRequest');
    expect(request?.model).toContain('readonly mode?: NodeModeProperty');
    expect(request?.model).toContain('readonly otherMode?: NodeOtherMode');
    expect(request?.model).toContain(
      'readonly levels?: (ItemNodeLevelsValue | null)[]',
    );
    expect(request?.imports.map(({ name }) => name)).toEqual([
      'NodeModeProperty',
      'NodeOtherMode',
      'ItemNodeLevelsValue',
    ]);
  });

  it.each([false, true])(
    'keeps the request tags valid when another union also maps the same subtype=%s',
    (otherUnion) => {
      const cat = { $ref: '#/components/schemas/Cat' };
      const taggedCat = (tag: string) => ({
        oneOf: [cat],
        discriminator: { propertyName: 'kind', mapping: { [tag]: cat.$ref } },
      });
      const context = createTestContextSpec({
        override: { useReadonly: true, enumGenerationType: 'enum' },
        spec: {
          components: {
            schemas: {
              Node: taggedCat('cat'),
              ...(otherUnion && { OtherPet: taggedCat('kitten') }),
              Cat: {
                type: 'object',
                properties: {
                  id: { type: 'string', readOnly: true },
                  name: { type: 'string' },
                },
              },
            },
          },
          paths: { '/node': { post: { requestBody: body, responses: {} } } },
        },
      });
      const projected = projectReadonlyRequests(context);
      const models = generateSchemasDefinition(
        projected.components?.schemas,
        { ...context, spec: projected },
        '',
      );
      expect(models.find(({ name }) => name === 'CatRequest')?.model).toContain(
        otherUnion
          ? 'readonly kind: CatRequestKind;'
          : 'readonly kind: CatKind;',
      );
      expect(
        models.filter(({ kind }) => kind === 'enum').map(({ name }) => name),
      ).toEqual(otherUnion ? ['CatKind', 'CatRequestKind'] : ['CatKind']);
      if (otherUnion) {
        expect(models.find(({ name }) => name === 'CatKind')?.model).toContain(
          "'kitten'",
        );
        expect(
          models.find(({ name }) => name === 'CatRequestKind')?.model,
        ).not.toContain("'kitten'");
      }
    },
  );

  it('preserves the enum in an allOf member after an earlier member disappears', () => {
    const context = createTestContextSpec({
      override: {
        useReadonly: true,
        aliasCombinedTypes: true,
        enumGenerationType: 'enum',
      },
      spec: {
        components: {
          schemas: {
            Node: {
              allOf: [
                {
                  type: 'object',
                  properties: { id: { type: 'string', readOnly: true } },
                },
                {
                  type: 'object',
                  properties: {
                    mode: { type: 'string', enum: ['fast', 'slow'] },
                  },
                },
              ],
            },
          },
        },
        paths: { '/node': { post: { requestBody: body, responses: {} } } },
      },
    });
    const projected = projectReadonlyRequests(context);
    const models = generateSchemasDefinition(
      projected.components?.schemas,
      { ...context, spec: projected },
      '',
    );
    expect(
      models.filter(({ kind }) => kind === 'enum').map(({ name }) => name),
    ).toEqual(['NodeAllOfTwoMode']);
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

  it('preserves literal tags on just the writable branches of a mixed request union', () => {
    const tag = { type: 'string', readOnly: true } as const;
    const context = createTestContextSpec({
      override: { useReadonly: true },
      spec: {
        components: {
          schemas: {
            Node: {
              type: 'object',
              required: ['kind'],
              properties: { kind: { type: 'string' } },
              anyOf: [
                { $ref: '#/components/schemas/Created' },
                { $ref: '#/components/schemas/Updated' },
                { $ref: '#/components/schemas/Other' },
              ],
              discriminator: {
                propertyName: 'kind',
                mapping: { created: 'Created', updated: 'Updated' },
              },
            },
            Created: {
              allOf: [{ $ref: '#/components/schemas/Tagged' }],
              properties: { note: { type: 'string' } },
            },
            Tagged: { type: 'object', properties: { kind: tag } },
            Other: {
              type: 'object',
              properties: { detail: { type: 'string' } },
            },
            Updated: {
              type: 'object',
              properties: { id: tag, value: { type: 'integer' } },
            },
          },
        },
        paths: { '/node': { post: { requestBody: body, responses: {} } } },
      },
    });
    const projected = projectReadonlyRequests(context);
    const schemas = projected.components?.schemas;
    // A mixed union needs structural dispatch to serialize its untagged branch.
    expect(schemas?.NodeRequest).toHaveProperty('discriminator', {
      propertyName: 'kind',
    });
    expect(schemas?.NodeRequest).not.toHaveProperty('properties.kind');
    expect(schemas?.NodeRequest).toMatchObject({
      anyOf: [
        { $ref: '#/components/schemas/CreatedRequest' },
        { $ref: '#/components/schemas/UpdatedRequest' },
        {
          allOf: [
            { $ref: '#/components/schemas/Other' },
            { properties: { kind: { type: 'string' } }, required: ['kind'] },
          ],
        },
      ],
    });
    const models = generateSchemasDefinition(
      schemas,
      { ...context, spec: projected },
      '',
    );
    expect(
      models.find(({ name }) => name === 'CreatedRequest')?.model,
    ).not.toContain('kind:');
    expect(
      models.find(({ name }) => name === 'UpdatedRequest')?.model,
    ).toContain('readonly kind:');
    expect(models.find(({ name }) => name === 'Updated')?.model).toContain(
      'readonly kind:',
    );
  });

  it('omits a parent-only readOnly tag locally to its union', () => {
    const variant = { $ref: '#/components/schemas/Entry' };
    const context = createTestContextSpec({
      override: { useReadonly: true },
      spec: {
        components: {
          schemas: {
            Node: {
              properties: { kind: { type: 'string', readOnly: true } },
              required: ['kind'],
              oneOf: [variant],
              discriminator: {
                propertyName: 'kind',
                mapping: { entry: variant.$ref },
              },
            },
            Entry: {
              type: 'object',
              properties: {
                kind: { type: 'string' },
                id: { type: 'string', readOnly: true },
                text: { type: 'string' },
              },
              required: ['kind', 'text'],
            },
          },
        },
        paths: {
          '/node': { post: { requestBody: body, responses: {} } },
          '/entry': {
            post: {
              requestBody: {
                content: { 'application/json': { schema: variant } },
              },
              responses: {},
            },
          },
        },
      },
    });
    const projected = projectReadonlyRequests(context);
    const schemas = projected.components?.schemas;
    expect(schemas?.NodeRequest).toMatchObject({
      oneOf: [{ $ref: '#/components/schemas/EntryRequest' }],
    });
    expect(schemas?.EntryRequest).toMatchObject({
      required: ['text'],
      properties: { text: { type: 'string' } },
    });
    expect(schemas?.EntryRequest).not.toHaveProperty('properties.kind');
    expect(schemas?.EntryRequest2).toMatchObject({
      required: ['kind', 'text'],
      properties: { kind: { type: 'string' } },
    });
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
