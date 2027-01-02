import { describe, expect, it } from 'vite-plus/test';

import {
  type CreateTestContextSpecOptions,
  createTestContextSpec,
  type TestOverride,
} from '../test-utils';
import {
  GetterPropType,
  type NormalizedInputOptions,
  type OpenApiPathItemObject,
} from '../types';
import { generateVerbsOptions } from './verbs-options';

const runVerbsOptions = ({
  verbs,
  pathRoute = '/pets',
  route = pathRoute,
  filters,
  output,
  override,
  spec,
}: {
  verbs: OpenApiPathItemObject;
  pathRoute?: string;
  route?: string;
  filters?: NormalizedInputOptions['filters'];
  output?: CreateTestContextSpecOptions['output'];
  override?: TestOverride;
  spec?: CreateTestContextSpecOptions['spec'];
}) => {
  const context = createTestContextSpec({ output, override, spec });
  const input: NormalizedInputOptions = {
    target: '',
    override: {},
    unsafeDisableValidation: false,
    filters,
  };

  return generateVerbsOptions({
    verbs,
    input,
    output: context.output,
    route,
    pathRoute,
    context,
  });
};

describe('generateVerbsOptions', () => {
  it('records that a transformer changed the success type', async () => {
    const flags = await Promise.all(
      ['unknown', 'Receipt'].map(async (success) => {
        const [{ response }] = await runVerbsOptions({
          verbs: {
            get: {
              operationId: 'getPet',
              responses: { 204: { description: 'Empty', content: {} } },
            },
          },
          override: {
            transformer: (verbOptions) => {
              verbOptions.response.definition.success = success;
              return verbOptions;
            },
          },
        });
        return response.hasCustomDefinition;
      }),
    );

    expect(flags).toEqual([undefined, true]);
  });

  it('inherits path-level parameters and merges operation params', async () => {
    const result = await runVerbsOptions({
      pathRoute: '/pets/{id}',
      route: '/pets/${id}',
      verbs: {
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'shared',
            in: 'query',
            schema: { type: 'string' },
          },
        ],
        get: {
          operationId: 'getPet',
          parameters: [
            {
              name: 'own',
              in: 'query',
              schema: { type: 'number' },
            },
          ],
          responses: { 200: { description: 'OK' } },
        },
        delete: {
          operationId: 'deletePet',
          responses: { 204: { description: 'No Content' } },
        },
      },
    });

    expect(result).toHaveLength(2);
    const [getOp, deleteOp] = result;

    expect(getOp.queryParams?.paramNames).toEqual(['shared', 'own']);
    expect(getOp.params.map((param) => param.name)).toEqual(['id']);
    expect(getOp.props.map(({ name, type }) => ({ name, type }))).toEqual([
      { name: 'id', type: GetterPropType.PARAM },
      { name: 'params', type: GetterPropType.QUERY_PARAM },
    ]);

    expect(deleteOp.queryParams?.paramNames).toEqual(['shared']);
    expect(deleteOp.params.map((param) => param.name)).toEqual(['id']);
    expect(deleteOp.props.map(({ name, type }) => ({ name, type }))).toEqual([
      { name: 'id', type: GetterPropType.PARAM },
      { name: 'params', type: GetterPropType.QUERY_PARAM },
    ]);
  });

  it('replaces a path-level param on name and location match', async () => {
    const result = await runVerbsOptions({
      verbs: {
        parameters: [
          {
            name: 'limit',
            in: 'query',
            required: false,
            schema: { type: 'string' },
          },
          {
            name: 'limit',
            in: 'header',
            schema: { type: 'string' },
          },
        ],
        get: {
          operationId: 'listPets',
          parameters: [
            {
              name: 'limit',
              in: 'query',
              required: true,
              schema: { type: 'number' },
            },
          ],
          responses: { 200: { description: 'OK' } },
        },
      },
      output: { headers: true },
    });

    expect(result).toHaveLength(1);
    const [getOp] = result;

    expect(getOp.queryParams?.paramNames).toEqual(['limit']);
    expect(getOp.queryParams?.isOptional).toBe(false);
    expect(getOp.queryParams?.schema.model).toContain('limit: number;');
    expect(getOp.queryParams?.schema.model).not.toContain('string');
    expect(getOp.headers?.paramNames).toEqual(['limit']);
    expect(getOp.headers?.isOptional).toBe(true);
    expect(getOp.headers?.schema.model).toContain('limit?: string;');
  });

  it('filters by include tag and ignores non-verb path-item keys', async () => {
    const verbs: OpenApiPathItemObject = {
      summary: 'Pets resource',
      parameters: [
        {
          name: 'shared',
          in: 'query',
          schema: { type: 'string' },
        },
      ],
      get: {
        operationId: 'listPets',
        tags: ['pets'],
        responses: { 200: { description: 'OK' } },
      },
      post: {
        operationId: 'createAdminPet',
        tags: ['admin'],
        responses: { 201: { description: 'Created' } },
      },
    };

    const filtered = await runVerbsOptions({
      verbs,
      filters: { tags: ['pets'], mode: 'include' },
    });
    expect(filtered.map((op) => op.operationId)).toEqual(['listPets']);

    const unfiltered = await runVerbsOptions({ verbs });
    expect(unfiltered.map((op) => op.operationId)).toEqual([
      'listPets',
      'createAdminPet',
    ]);
  });

  it('includes headers only when output.headers is true', async () => {
    const verbs: OpenApiPathItemObject = {
      get: {
        operationId: 'listPets',
        parameters: [
          {
            name: 'X-Trace-Id',
            in: 'header',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: { 200: { description: 'OK' } },
      },
    };

    const [withoutHeaders] = await runVerbsOptions({
      verbs,
      output: { headers: false },
    });
    expect(withoutHeaders.headers).toBeUndefined();
    expect(
      withoutHeaders.props.some((prop) => prop.type === GetterPropType.HEADER),
    ).toBe(false);

    const [withHeaders] = await runVerbsOptions({
      verbs,
      output: { headers: true },
    });
    expect(withHeaders.headers?.schema.name).toBe('ListPetsHeaders');
    expect(withHeaders.headers?.paramNames).toEqual(['X-Trace-Id']);
    expect(withHeaders.props).toContainEqual(
      expect.objectContaining({
        name: 'headers',
        definition: 'headers: ListPetsHeaders',
        type: GetterPropType.HEADER,
      }),
    );
  });

  it('applies override.requestOptions precedence across levels', async () => {
    const result = await runVerbsOptions({
      verbs: {
        get: {
          operationId: 'plainOp',
          responses: { 200: { description: 'OK' } },
        },
        post: {
          operationId: 'taggedOp',
          tags: ['pets'],
          responses: { 200: { description: 'OK' } },
        },
        put: {
          operationId: 'overriddenOp',
          tags: ['pets'],
          responses: { 200: { description: 'OK' } },
        },
      },
      override: {
        requestOptions: { timeout: 1000 },
        tags: {
          pets: {
            requestOptions: { timeout: 2000 },
          },
        },
        operations: {
          overriddenOp: {
            requestOptions: { timeout: 3000 },
          },
        },
      },
    });

    expect(result).toHaveLength(3);
    const [plainOp, taggedOp, overriddenOp] = result;

    expect(plainOp.override.requestOptions).toEqual({ timeout: 1000 });
    expect(taggedOp.override.requestOptions).toEqual({ timeout: 2000 });
    expect(overriddenOp.override.requestOptions).toEqual({ timeout: 3000 });
  });

  it.each([
    {
      levels: 'global and tag',
      global: { Accept: 'global' },
      tag: { accept: 'tag' },
      operation: undefined,
      expected: { accept: 'tag' },
    },
    {
      levels: 'tag and operation',
      global: undefined,
      tag: { accept: 'tag' },
      operation: { ACCEPT: 'operation' },
      expected: { ACCEPT: 'operation' },
    },
    {
      levels: 'global and operation',
      global: { Accept: 'global' },
      tag: undefined,
      operation: { accept: 'operation' },
      expected: { accept: 'operation' },
    },
    {
      levels: 'all levels, with the global spelling at the operation',
      global: { Accept: 'global' },
      tag: { accept: 'tag' },
      operation: { Accept: 'operation' },
      expected: { Accept: 'operation' },
    },
  ])(
    'replaces a request header in any letter case across levels ($levels)',
    async ({ global, tag, operation, expected }) => {
      const [{ override }] = await runVerbsOptions({
        verbs: {
          get: {
            operationId: 'listPets',
            tags: ['pets'],
            responses: { 200: { description: 'OK' } },
          },
        },
        override: {
          requestOptions: { headers: { 'X-Global': '1', ...global } },
          tags: {
            pets: { requestOptions: { headers: { 'X-Tag': '2', ...tag } } },
          },
          operations: {
            listPets: {
              requestOptions: { headers: { 'X-Operation': '3', ...operation } },
            },
          },
        },
      });

      expect(override.requestOptions).toEqual({
        headers: {
          'X-Global': '1',
          'X-Tag': '2',
          'X-Operation': '3',
          ...expected,
        },
      });
    },
  );

  it.each([
    {
      name: 'takes the whole value of the most specific level for a name in two spellings',
      global: { Accept: ['a'] },
      tag: { accept: ['b'] },
      operation: { Accept: ['c'] },
      expected: { Accept: ['c'] },
    },
    {
      name: 'keeps the last of two spellings inside one level',
      global: { Accept: 'first', accept: 'last' },
      tag: {},
      operation: {},
      expected: { accept: 'last' },
    },
    {
      name: 'leaves the merged headers as they are without a second spelling',
      global: { 'X-B': 'b', 'X-List': ['a'] },
      tag: { 'X-A': 'a', 'X-List': ['b'] },
      operation: { 'X-B': 'operation' },
      expected: { 'X-B': 'operation', 'X-List': ['a', 'b'], 'X-A': 'a' },
    },
  ])('$name', async ({ global, tag, operation, expected }) => {
    const [{ override }] = await runVerbsOptions({
      verbs: {
        get: {
          operationId: 'listPets',
          tags: ['pets'],
          responses: { 200: { description: 'OK' } },
        },
      },
      override: {
        requestOptions: { headers: global },
        tags: { pets: { requestOptions: { headers: tag } } },
        operations: { listPets: { requestOptions: { headers: operation } } },
      },
    });

    // Compared as text, because the order of the headers is part of the output.
    expect(JSON.stringify(override.requestOptions)).toBe(
      JSON.stringify({ headers: expected }),
    );
  });

  it('renames only the targeted operation via operationName', async () => {
    const result = await runVerbsOptions({
      verbs: {
        get: {
          operationId: 'listPets',
          responses: { 200: { description: 'OK' } },
        },
        post: {
          operationId: 'createPet',
          responses: { 201: { description: 'Created' } },
        },
      },
      override: {
        operations: {
          listPets: {
            operationName: () => 'fetchAllPets',
          },
        },
      },
    });

    expect(result).toHaveLength(2);
    const [getOp, postOp] = result;

    expect(getOp.operationId).toBe('listPets');
    expect(getOp.operationName).toBe('fetchAllPets');
    expect(getOp.typeName).toBe('fetchAllPets');

    expect(postOp.operationId).toBe('createPet');
    expect(postOp.operationName).toBe('createPet');
    expect(postOp.typeName).toBe('createPet');
  });

  // The Angular `accept` branches are typed from the representations of a
  // referenced response, so that client resolves them without
  // `useDatesTransform` (#5053).
  it('resolves response representations for the angular client', async () => {
    const result = await runVerbsOptions({
      pathRoute: '/ref',
      verbs: {
        get: {
          operationId: 'readRef',
          responses: {
            200: { $ref: '#/components/responses/Report' },
          },
        },
      },
      output: { client: 'angular' },
      spec: {
        components: {
          responses: {
            Report: {
              description: 'ok',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                  },
                },
                'text/plain': { schema: { type: 'string' } },
              },
            },
          },
        },
      },
    });

    expect(result).toHaveLength(1);
    const representations = result[0].response.types.success[0].representations;
    expect(representations?.map(({ contentType }) => contentType)).toEqual([
      'application/json',
      'text/plain',
    ]);
    expect(representations?.[0].value).toContain('name?: string');
    expect(representations?.[1].value).toBe('string');
  });

  it('handles a frozen response returned by override.transformer', async () => {
    const result = await runVerbsOptions({
      pathRoute: '/frozen',
      verbs: {
        get: {
          operationId: 'readFrozen',
          responses: {
            200: {
              description: 'ok',
              content: {
                'application/json': { schema: { type: 'string' } },
              },
            },
          },
        },
      },
      output: {
        client: 'angular-query',
        override: {
          transformer: (verbOption) =>
            Object.freeze({
              ...verbOption,
              response: Object.freeze({
                ...verbOption.response,
                definition: Object.freeze({
                  ...verbOption.response.definition,
                  success: 'CustomString',
                }),
              }),
            }),
        },
      },
    });

    expect(result).toHaveLength(1);
    expect(result[0].response.definition.success).toBe('CustomString');
    expect(result[0].response.hasCustomDefinition).toBe(true);
  });
});
