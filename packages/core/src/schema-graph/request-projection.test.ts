import { describe, expect, it } from 'vite-plus/test';

import { generateComponentDefinition } from '../generators/component-definition';
import { generateParameterDefinition } from '../generators/parameter-definition';
import { generateSchemasDefinition } from '../generators/schema-definition';
import { getBody } from '../getters/body';
import { createTestContextSpec } from '../test-utils';
import { typeCheck } from '../test-utils/typescript';
import {
  type OpenApiNonBooleanSchemaObject,
  type OpenApiRequestBodyObject,
  type OpenApiSchemaObject,
  OutputClient,
} from '../types';
import { createSchemaOutputPlan } from '../writers/schema-output-plan';
import { getSourceAllOfIndex } from './read-only';
import { getComponentSchema, getRef } from './refs';
import { projectReadonlyRequests } from './request-projection';
import { isNonBoolean } from './schema-type';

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

  it.each(['oneOf', 'anyOf'] as const)(
    'keeps writable %s siblings when an allOf reference is emptied',
    (keyword) => {
      const base = { $ref: '#/components/schemas/Base' };
      const alternatives = {
        description: 'Select a name or a code.',
        [keyword]: [
          { $ref: '#/components/schemas/Name' },
          { $ref: '#/components/schemas/Code' },
        ],
      };
      const writable: OpenApiNonBooleanSchemaObject = {
        type: 'object',
        required: ['scope'],
        properties: { scope: { type: 'string' } },
      };
      const context = createTestContextSpec({
        override: { useReadonly: true },
        spec: {
          components: {
            schemas: {
              Base: {
                type: 'object',
                required: ['id'],
                properties: { id: { type: 'string' } },
              },
              Name: {
                type: 'object',
                required: ['name'],
                properties: { name: { type: 'string' } },
              },
              Code: {
                type: 'object',
                required: ['code'],
                properties: { code: { type: 'number' } },
              },
              Node: {
                allOf: [
                  { ...base, description: 'Server fields.' },
                  { ...base, ...alternatives },
                  { ...base, ...writable },
                  {
                    type: 'object',
                    required: ['id'],
                    properties: { id: { type: 'string', readOnly: true } },
                  },
                ],
              },
            },
          },
          paths: { '/node': { post: { requestBody: body, responses: {} } } },
        },
      });
      const projected = projectReadonlyRequests(context);
      const schemas = projected.components?.schemas;
      const request = schemas?.NodeRequest;
      expect(request).toEqual({ allOf: [alternatives, writable] });
      if (!isNonBoolean(request) || !request.allOf)
        throw new Error('Expected request allOf');
      expect(getSourceAllOfIndex(request.allOf[0], 0)).toBe(1);

      const models = generateSchemasDefinition(
        schemas,
        { ...context, spec: projected },
        '',
      );
      const requestModel = models.find(({ name }) => name === 'NodeRequest');
      expect(requestModel?.model).toContain('Name | Code');
      expect(requestModel?.model).toContain('readonly scope: string;');
      expect(requestModel?.imports.map(({ name }) => name)).toEqual([
        'Name',
        'Code',
      ]);
    },
  );

  it('specializes a referenced allOf base only for the keys an overlay omits', () => {
    const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
    const requestBody = (name: string): OpenApiRequestBodyObject => ({
      content: { 'application/json': { schema: ref(name) } },
    });
    const overlay = (...keys: string[]): OpenApiNonBooleanSchemaObject => ({
      type: 'object',
      properties: Object.fromEntries(
        keys.map((key) => [key, { type: 'string', readOnly: true }]),
      ),
    });
    const base: OpenApiSchemaObject = {
      type: 'object',
      required: ['id', 'stamp', 'name'],
      properties: {
        id: { type: 'string' },
        stamp: { type: 'string' },
        name: { type: 'string' },
        child: ref('Base'),
      },
    };
    const context = createTestContextSpec({
      override: { useReadonly: true },
      spec: {
        components: {
          schemas: {
            Base: base,
            Alias: ref('Base'),
            ById: { allOf: [ref('Base'), overlay('id')] },
            Same: { allOf: [ref('Base'), overlay('id', 'unused')] },
            ByStamp: { allOf: [ref('Alias'), overlay('stamp')] },
            Both: { allOf: [ref('Base'), overlay('stamp', 'id')] },
            BothReordered: { allOf: [ref('Base'), overlay('id', 'stamp')] },
            RefSibling: { allOf: [{ ...ref('Base'), ...overlay('id') }] },
            Unrelated: { allOf: [ref('Base'), overlay('unused')] },
          },
        },
        paths: Object.fromEntries(
          [
            'ById',
            'Same',
            'ByStamp',
            'Both',
            'BothReordered',
            'RefSibling',
            'Unrelated',
            'Base',
          ].map((name) => [
            `/${name}`,
            { post: { requestBody: requestBody(name), responses: {} } },
          ]),
        ),
      },
    });
    const projected = projectReadonlyRequests(context);
    const projectedContext = { ...context, spec: projected };
    const target = (ref: string | undefined) =>
      ref ? getComponentSchema(ref, projectedContext) : undefined;
    const memberRef = (name: string) => {
      const request = target(ref(`${name}Request`).$ref);
      return isNonBoolean(request) ? getRef(request.allOf?.[0]) : undefined;
    };
    const checkBase = (reference: string | undefined, keys: string[]) => {
      expect(target(reference)).toEqual({
        type: 'object',
        required: keys,
        properties: {
          ...Object.fromEntries(keys.map((key) => [key, { type: 'string' }])),
          child: ref('Base'),
        },
      });
    };

    const withoutId = memberRef('ById');
    checkBase(withoutId, ['stamp', 'name']);
    expect(memberRef('Same')).toBe(withoutId);
    expect(memberRef('RefSibling')).toBe(withoutId);
    checkBase(getRef(target(memberRef('ByStamp'))), ['id', 'name']);
    const withoutBoth = memberRef('Both');
    checkBase(withoutBoth, ['name']);
    expect(memberRef('BothReordered')).toBe(withoutBoth);
    expect(memberRef('Unrelated')).toBe(ref('Base').$ref);
    checkBase(ref('Base').$ref, ['id', 'stamp', 'name']);
    expect(projected.paths?.['/Base']).toBe(context.spec.paths?.['/Base']);
  });

  it('preserves literal tags on just the writable branches of a mixed request union', () => {
    const tag = { type: 'string', readOnly: true } as const;
    const context = createTestContextSpec({
      override: { useReadonly: true, enumGenerationType: 'union' },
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
      typeCheck(
        {
          'models.ts': models.map(({ model }) => model).join('\n'),
          'consumer.ts': `import type { UpdatedRequest } from './models';
const valid: UpdatedRequest['kind'] = 'updated';
// @ts-expect-error Only the writable discriminator literal is valid.
const invalid: UpdatedRequest['kind'] = 'created';`,
        },
        { compilerOptions: { strict: true, skipLibCheck: true, types: [] } },
      ),
    ).toEqual([]);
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

  it('checks multi-member allOf annotations without looping on aliases', () => {
    const serverId = { $ref: '#/components/schemas/ServerId' };
    const cycle = { $ref: '#/components/schemas/Cycle' };
    const suffix = { maxLength: 32 };
    const writable: OpenApiSchemaObject = { allOf: [cycle, suffix] };
    const context = createTestContextSpec({
      override: { useReadonly: true },
      spec: {
        components: {
          schemas: {
            ServerId: { type: 'string', readOnly: true },
            Cycle: { allOf: [cycle, { type: 'string' }] },
            Node: {
              type: 'object',
              required: ['id', 'label'],
              properties: {
                id: { allOf: [serverId, suffix] },
                label: writable,
              },
            },
          },
        },
        paths: { '/node': { post: { requestBody: body, responses: {} } } },
      },
    });

    expect(
      projectReadonlyRequests(context).components?.schemas?.NodeRequest,
    ).toEqual({
      type: 'object',
      required: ['label'],
      properties: { label: writable },
    });
  });
});
