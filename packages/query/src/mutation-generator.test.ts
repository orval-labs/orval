import {
  GetterPropType,
  type OpenApiDocument,
  OutputHttpClient,
} from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  createTestContextSpec,
  createTestGeneratorOptions,
  createTestGeneratorVerbOptions,
} from '../../core/src/test-utils';
import { createFrameworkAdapter } from './frameworks';
import {
  createGenerateInvalidateCalls,
  generateMutationHook,
  getMutationOptionsPathParamNames,
  getMutationOptionsUrl,
  getMutatorMutationOptionsLiteral,
} from './mutation-generator';

describe('getMutationOptionsUrl', () => {
  it('keeps static routes unchanged', () => {
    expect(getMutationOptionsUrl('/pets', [])).toBe('/pets');
  });

  it('converts path params to route-pattern placeholders', () => {
    expect(getMutationOptionsUrl('/pets/${petId}', ['petId'])).toBe(
      '/pets/{petId}',
    );
  });

  it('converts embedded path params without referencing scoped variables', () => {
    expect(
      getMutationOptionsUrl('/api/v${version}/entity/${entityId}', [
        'version',
        'entityId',
      ]),
    ).toBe('/api/v{version}/entity/{entityId}');
  });

  it('keeps runtime baseUrl expressions intact', () => {
    expect(
      getMutationOptionsUrl('${getBaseUrl()}/api/v${version}', ['version']),
    ).toBe('${getBaseUrl()}/api/v{version}');
  });

  it('only converts path params in the route suffix when a path route is provided', () => {
    expect(
      getMutationOptionsUrl(
        '${version}/api/v${version}/entity/${entityId}',
        ['version', 'entityId'],
        '/api/v${version}/entity/${entityId}',
      ),
    ).toBe('${version}/api/v{version}/entity/{entityId}');
  });

  it('handles base URLs that remove the path route leading slash', () => {
    expect(
      getMutationOptionsUrl(
        '${getBaseUrl()}api/v${version}/entity/${entityId}',
        ['version', 'entityId'],
        '/api/v${version}/entity/${entityId}',
      ),
    ).toBe('${getBaseUrl()}api/v{version}/entity/{entityId}');
  });

  it('keeps non-path template expressions intact', () => {
    expect(
      getMutationOptionsUrl('/api/${tenant}/entity/${entityId}', ['entityId']),
    ).toBe('/api/${tenant}/entity/{entityId}');
  });
});

describe('getMutationOptionsPathParamNames', () => {
  it('extracts names from destructured named path params', () => {
    expect(
      getMutationOptionsPathParamNames([
        {
          type: GetterPropType.PARAM,
          name: 'petId',
          definition: 'petId: string',
          implementation: 'petId',
          default: undefined,
          required: true,
        },
        {
          type: GetterPropType.NAMED_PATH_PARAMS,
          name: 'params',
          definition: 'params: PathParams',
          implementation:
            '{ version = 1, entityId: entity, ...rest, tenantId }',
          default: false,
          required: true,
          destructured: '{ version = 1, entityId: entity, ...rest, tenantId }',
          schema: {
            name: 'PathParams',
            model: '',
            imports: [],
          },
        },
      ]),
    ).toEqual(['petId', 'version', 'entityId', 'tenantId']);
  });
});

describe('createGenerateInvalidateCalls', () => {
  // No spec, so every target falls through to the zero-arg query key call.
  const generate = createGenerateInvalidateCalls(
    undefined,
    true,
    false,
    undefined,
    undefined,
  );

  it('emits a plain query key for a single target', () => {
    expect(
      generate([{ query: 'listPets', invalidateMode: 'invalidate' }]),
    ).toBe(
      '    queryClient.invalidateQueries({ queryKey: getListPetsQueryKey() }),',
    );
  });

  it('folds several targets into one call so they cannot cancel each other', () => {
    // Keys are derived from the URL path, so targets routinely overlap
    // (`/pets` partially matches `/pets/{petId}`). One `invalidateQueries` per
    // target would abort the refetch the previous one just started, because
    // `cancelRefetch` defaults to true.
    expect(
      generate([
        { query: 'listPets', invalidateMode: 'invalidate' },
        { query: 'showPetById', invalidateMode: 'invalidate' },
      ]),
    ).toBe(
      '    queryClient.invalidateQueries({ predicate: (query) => [getListPetsQueryKey(), getShowPetByIdQueryKey()].some((queryKey) => matchQuery({ queryKey }, query)) }),',
    );
  });

  it('keeps reset targets in their own call', () => {
    expect(
      generate([
        { query: 'listPets', invalidateMode: 'invalidate' },
        { query: 'showPetById', invalidateMode: 'invalidate' },
        { query: 'petStats', invalidateMode: 'reset' },
      ]),
    ).toBe(
      [
        '    queryClient.invalidateQueries({ predicate: (query) => [getListPetsQueryKey(), getShowPetByIdQueryKey()].some((queryKey) => matchQuery({ queryKey }, query)) }),',
        '    queryClient.resetQueries({ queryKey: getPetStatsQueryKey() }),',
      ].join('\n'),
    );
  });
});

describe('createGenerateInvalidateCalls — issue #4230: useOperationIdAsQueryKey', () => {
  const spec = {
    paths: {
      '/traffic-chart/{source}': {
        post: {
          operationId: 'getTrafficChart',
          parameters: [
            { name: 'source', in: 'path', required: true, schema: {} },
          ],
        },
      },
    },
  };

  it.each([false, true])(
    'uses the operation name as the key prefix for broad invalidation, including infinite keys (shouldSplitQueryKey: %s)',
    (shouldSplitQueryKey) => {
      const statement = createGenerateInvalidateCalls(
        spec,
        shouldSplitQueryKey,
        true,
        undefined,
        undefined,
      )([{ query: 'getTrafficChart', invalidateMode: 'invalidate' }]);

      expect(statement).toBe(
        "    queryClient.invalidateQueries({ predicate: (query) => [['getTrafficChart'], ['infinite', 'getTrafficChart']].some((queryKey) => matchQuery({ queryKey }, query)) }),",
      );
    },
  );

  it('still calls the query key function when params are given', () => {
    const statement = createGenerateInvalidateCalls(
      spec,
      false,
      true,
      undefined,
      undefined,
    )([
      {
        query: 'getTrafficChart',
        params: ['source'],
        invalidateMode: 'invalidate',
      },
    ]);

    expect(statement).toBe(
      '    queryClient.invalidateQueries({ queryKey: getGetTrafficChartQueryKey(variables.source) }),',
    );
  });

  it('keeps the URL predicate when useOperationIdAsQueryKey is off', () => {
    const statement = createGenerateInvalidateCalls(
      spec,
      false,
      false,
      undefined,
      undefined,
    )([{ query: 'getTrafficChart', invalidateMode: 'invalidate' }]);

    expect(statement).toContain("startsWith('/traffic-chart/')");
  });
});

describe('createGenerateInvalidateCalls — GHSA-5g7p-r63h-5vfw: broad-invalidation predicate injection', () => {
  // The route prefix reaches the predicate as `getRoute` output, which is
  // escaped for a backtick context and so leaves `'` alone. Emitting it into a
  // single-quoted `startsWith(...)` literal without escaping let a spec path
  // close the literal and splice the rest of the path in as live code that
  // runs in the consumer app every time the invalidation predicate is
  // evaluated.
  const injectedPath = "/pets'+(globalThis.__pwned=1)+'/{id}";

  const specWith = (route: string) => ({
    paths: {
      [route]: {
        get: {
          operationId: 'showPetById',
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
        },
      },
    },
  });

  const target = [
    { query: 'showPetById', invalidateMode: 'invalidate' as const },
  ];

  // The emitted predicate body, so it can be evaluated in isolation.
  const predicateOf = (call: string) => {
    const match = /predicate: \(query\) => \((.*)\)\s*\}\),$/.exec(call);
    expect(match, `no predicate in: ${call}`).not.toBeNull();
    // oxlint-disable-next-line typescript/no-non-null-assertion
    return match![1];
  };

  it('escapes the quote instead of emitting the payload as code', () => {
    const statement = createGenerateInvalidateCalls(
      specWith(injectedPath),
      false,
      false,
      undefined,
      undefined,
    )(target);

    expect(statement).toContain(
      String.raw`startsWith('/pets\'+(globalThis.__pwned=1)+\'/')`,
    );

    // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func
    const predicate = new Function(
      'query',
      `return ${predicateOf(statement)}`,
    ) as (query: { queryKey: unknown[] }) => boolean;

    predicate({ queryKey: ["/pets'+(globalThis.__pwned=1)+'/123"] });
    expect((globalThis as Record<string, unknown>).__pwned).toBeUndefined();
  });

  it('still matches the real route the query key is built from', () => {
    const statement = createGenerateInvalidateCalls(
      specWith(injectedPath),
      false,
      false,
      undefined,
      undefined,
    )(target);

    // oxlint-disable-next-line typescript/no-implied-eval, eslint/no-new-func
    const predicate = new Function(
      'query',
      `return ${predicateOf(statement)}`,
    ) as (query: { queryKey: unknown[] }) => boolean;

    // Escaping must round-trip: the predicate still recognizes a cache key
    // built from the same (weird but legal) spec path.
    expect(
      predicate({ queryKey: ["/pets'+(globalThis.__pwned=1)+'/123"] }),
    ).toBe(true);
    expect(predicate({ queryKey: ['/other/123'] })).toBe(false);
  });

  it('escapes the quote with a static baseUrl too', () => {
    const statement = createGenerateInvalidateCalls(
      specWith(injectedPath),
      false,
      false,
      'http://localhost:8000',
      undefined,
    )(target);

    expect(statement).toContain(
      String.raw`startsWith('http://localhost:8000/pets\'+(globalThis.__pwned=1)+\'/')`,
    );
  });

  it('keeps the runtime-baseUrl template-literal branch interpolating only the baseUrl', () => {
    const statement = createGenerateInvalidateCalls(
      specWith(injectedPath),
      false,
      false,
      { runtime: 'getBaseUrl()' },
      undefined,
    )(target);

    // Backtick branch: `'` is inert there, and jsesc already neutralized any
    // backtick/`${` in the spec text, so the only interpolation is ours.
    expect(statement).toContain(
      "startsWith(`${getBaseUrl()}/pets'+(globalThis.__pwned=1)+'/`)",
    );
    expect(statement).not.toContain('${globalThis');
  });

  it('escapes the quote in split-query-key segments', () => {
    const statement = createGenerateInvalidateCalls(
      specWith(injectedPath),
      true,
      false,
      undefined,
      undefined,
    )(target);

    expect(statement).toContain(
      String.raw`queryKey: ['pets\'+(globalThis.__pwned=1)+\'']`,
    );
  });

  it('escapes the quote in the verb-prefixed predicate', () => {
    const statement = createGenerateInvalidateCalls(
      {
        paths: {
          [injectedPath]: {
            delete: {
              operationId: 'showPetById',
              parameters: [
                {
                  name: 'id',
                  in: 'path',
                  required: true,
                  schema: { type: 'string' },
                },
              ],
            },
          },
        },
      },
      false,
      false,
      undefined,
      undefined,
    )(target);

    expect(statement).toContain("query.queryKey[0] === 'DELETE'");
    expect(statement).toContain(
      String.raw`startsWith('/pets\'+(globalThis.__pwned=1)+\'/')`,
    );
  });
});

describe('createGenerateInvalidateCalls — issue #4841: operation and path item servers', () => {
  const server = (name: string) => [{ url: `https://${name}.example.com` }];

  it.each([
    ['operation', server('operation'), server('path')],
    ['path', undefined, server('path')],
    ['root', undefined, undefined],
  ])(
    'prefixes the route with the %s server',
    (expected, operationServers, pathServers) => {
      const parameters = [{ name: 'petId', in: 'path', required: true }];
      const statement = createGenerateInvalidateCalls(
        {
          paths: {
            '/pets/{petId}': {
              servers: pathServers,
              get: {
                operationId: 'showPetById',
                parameters,
                servers: operationServers,
              },
            },
          },
        },
        false,
        false,
        { getBaseUrlFromSpecification: true },
        server('root'),
      )([{ query: 'showPetById', invalidateMode: 'invalidate' }]);

      expect(statement).toContain(
        `startsWith('https://${expected}.example.com/pets/')`,
      );
    },
  );
});

describe('getMutatorMutationOptionsLiteral', () => {
  it('passes the generated onSuccess to the mutator so the invalidation runs', () => {
    expect(getMutatorMutationOptionsLiteral(true)).toBe(
      '{...mutationOptions, mutationFn, onSuccess}',
    );
  });

  it('omits onSuccess when no invalidation handler is generated', () => {
    expect(getMutatorMutationOptionsLiteral(false)).toBe(
      '{...mutationOptions, mutationFn}',
    );
  });
});

describe('createGenerateInvalidateCalls — issue #4666: $ref path parameters', () => {
  const target = [
    { query: 'showPetById', invalidateMode: 'invalidate' as const },
  ];

  const generateFor = (spec: Record<string, unknown>) =>
    createGenerateInvalidateCalls(
      spec,
      false,
      false,
      undefined,
      undefined,
    )(target);

  it('uses route-prefix predicate when an operation path param is a $ref', () => {
    const statement = generateFor({
      paths: {
        '/pets/{petId}': {
          get: {
            operationId: 'showPetById',
            parameters: [{ $ref: '#/components/parameters/PetId' }],
          },
        },
      },
      components: {
        parameters: {
          PetId: {
            name: 'petId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        },
      },
    });

    expect(statement).toBe(
      "    queryClient.invalidateQueries({ predicate: (query) => (typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith('/pets/')) }),",
    );
  });

  it('uses route-prefix predicate when a path-item param is a $ref', () => {
    const statement = generateFor({
      paths: {
        '/pets/{petId}': {
          parameters: [{ $ref: '#/components/parameters/PetId' }],
          get: {
            operationId: 'showPetById',
          },
        },
      },
      components: {
        parameters: {
          PetId: {
            name: 'petId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        },
      },
    });

    expect(statement).toBe(
      "    queryClient.invalidateQueries({ predicate: (query) => (typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith('/pets/')) }),",
    );
  });

  it('keeps the zero-arg queryKey call when a $ref path param defines a default', () => {
    const statement = generateFor({
      paths: {
        '/pets/{petId}': {
          get: {
            operationId: 'showPetById',
            parameters: [{ $ref: '#/components/parameters/DefaultPetId' }],
          },
        },
      },
      components: {
        parameters: {
          DefaultPetId: {
            name: 'petId',
            in: 'path',
            required: true,
            schema: { type: 'string', default: '0' },
          },
        },
      },
    });

    expect(statement).toBe(
      '    queryClient.invalidateQueries({ queryKey: getShowPetByIdQueryKey() }),',
    );
  });

  it('lets an operation-level parameter override a path-level parameter with the same name', () => {
    const statement = generateFor({
      paths: {
        '/pets/{petId}': {
          parameters: [{ $ref: '#/components/parameters/PetId' }],
          get: {
            operationId: 'showPetById',
            parameters: [
              {
                name: 'petId',
                in: 'path',
                required: true,
                schema: { type: 'string', default: 'default-pet' },
              },
            ],
          },
        },
      },
      components: {
        parameters: {
          PetId: {
            name: 'petId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        },
      },
    });

    expect(statement).toBe(
      '    queryClient.invalidateQueries({ queryKey: getShowPetByIdQueryKey() }),',
    );
  });

  it('uses route-prefix predicate when a $ref path param overrides a defaulted path-level param', () => {
    const statement = generateFor({
      paths: {
        '/pets/{petId}': {
          parameters: [
            {
              name: 'petId',
              in: 'path',
              required: true,
              schema: { type: 'string', default: 'default-pet' },
            },
          ],
          get: {
            operationId: 'showPetById',
            parameters: [{ $ref: '#/components/parameters/PetId' }],
          },
        },
      },
      components: {
        parameters: {
          PetId: {
            name: 'petId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        },
      },
    });

    expect(statement).toBe(
      "    queryClient.invalidateQueries({ predicate: (query) => (typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith('/pets/')) }),",
    );
  });

  it('resolves escaped JSON pointers and $ref pathItems without hanging on cycles', () => {
    const escapedStatement = generateFor({
      paths: {
        '/pets/{petId}': {
          $ref: '#/components/pathItems/PetById',
        },
      },
      components: {
        pathItems: {
          PetById: {
            get: {
              operationId: 'showPetById',
              parameters: [{ $ref: '#/components/parameters/pet~1id%20ref' }],
            },
          },
        },
        parameters: {
          'pet/id ref': {
            name: 'petId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        },
      },
    });

    expect(escapedStatement).toBe(
      "    queryClient.invalidateQueries({ predicate: (query) => (typeof query.queryKey[0] === 'string' && query.queryKey[0].startsWith('/pets/')) }),",
    );

    const cyclicStatement = generateFor({
      paths: {
        '/pets/{petId}': {
          get: {
            operationId: 'showPetById',
            parameters: [{ $ref: '#/components/parameters/Loop' }],
          },
        },
      },
      components: {
        parameters: {
          Loop: { $ref: '#/components/parameters/Loop' },
        },
      },
    });

    expect(cyclicStatement).toBe(
      '    queryClient.invalidateQueries({ queryKey: getShowPetByIdQueryKey() }),',
    );
  });

  it('keeps cross-file query-key imports aligned with the emitted invalidation filter', async () => {
    const adapter = createFrameworkAdapter({ outputClient: 'react-query' });
    const runHook = async (
      route: string,
      useOperationIdAsQueryKey: boolean,
    ) => {
      const spec: OpenApiDocument = {
        openapi: '3.1.0',
        info: { title: 'Pets', version: '1.0.0' },
        paths: {
          [route]: {
            get: {
              operationId: 'showPetById',
              parameters: [{ $ref: '#/components/parameters/PetId' }],
            },
          },
        },
        components: {
          parameters: {
            PetId: {
              name: 'petId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          },
        },
      };

      const verbOptions = createTestGeneratorVerbOptions({
        verb: 'put',
        route: '/pets/${petId}',
        pathRoute: '/pets/{petId}',
        operationId: 'updatePet',
        operationName: 'updatePet',
        typeName: 'updatePet',
        override: {
          query: {
            useOperationIdAsQueryKey,
            mutationInvalidates: [
              {
                onMutations: ['updatePet'],
                invalidates: [{ query: 'showPetById', file: '../pets/pets' }],
              },
            ],
          },
        },
      });
      const options = createTestGeneratorOptions({
        context: createTestContextSpec({ spec }),
      });

      return generateMutationHook({
        verbOptions,
        options,
        isRequestOptions: true,
        httpClient: OutputHttpClient.FETCH,
        doc: '',
        adapter,
      });
    };

    const withStaticPrefix = await runHook('/pets/{petId}', false);
    expect(withStaticPrefix.implementation).toContain("startsWith('/pets/')");
    expect(withStaticPrefix.imports).toEqual([]);

    const withoutStaticPrefix = await runHook('/{petId}/pets', false);
    expect(withoutStaticPrefix.implementation).toContain(
      'getShowPetByIdQueryKey()',
    );
    expect(withoutStaticPrefix.imports).toEqual([
      {
        name: 'getShowPetByIdQueryKey',
        importPath: '../pets/pets',
        values: true,
      },
    ]);

    const withOpIdKey = await runHook('/{petId}/pets', true);
    expect(withOpIdKey.implementation).toContain(
      "[['showPetById'], ['infinite', 'showPetById']]",
    );
    expect(withOpIdKey.imports).toEqual([]);
  });
});
