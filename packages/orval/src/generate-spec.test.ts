import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { styleText } from 'node:util';

import {
  collectOutdatedGeneratedFiles,
  consoleReporter,
  createGeneratedFileCheck,
  createSuccessMessage,
  dynamicImport,
  type FakerMockOptions,
  type GeneratorVerbOptions,
  noopReporter,
  type OpenApiDocument,
  type OpenApiMediaTypeObject,
  type OpenApiReferenceObject,
  type OpenApiRequestBodyObject,
  type OpenApiResponseObject,
  OutputMockType,
  type OutputMode,
  type OutputOptions,
  type OverrideOutput,
  setLogLevel,
  setProjectName,
  withGeneratedFileCheck,
  withReporter,
  type WorkspaceExportsFn,
} from '@orval/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

const outputFile = async (file: string, content: string) => {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, content);
};

import { generateSpec } from './generate-spec';
import { logger } from './logger';
import { normalizeOptions } from './utils';

const PETSTORE_SPEC: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'Petstore', version: '1.0.0' },
  paths: {
    '/pets': {
      get: {
        operationId: 'listPets',
        responses: {
          '200': {
            description: 'A list of pets',
            content: {
              'application/json': {
                schema: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/Pet' },
                },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Pet: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'integer' },
          name: { type: 'string' },
        },
      },
    },
  },
};

const URL_HELPER_COLLISION_SPEC: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'URL helper collision', version: '1.0.0' },
  paths: {
    '/foo': {
      get: {
        operationId: 'foo',
        responses: { '200': { description: 'OK' } },
      },
    },
    '/get-foo-url': {
      get: {
        operationId: 'getFooUrl',
        responses: { '200': { description: 'OK' } },
      },
    },
  },
};

const ROUTED_SCHEMA_SPEC: OpenApiDocument = {
  ...PETSTORE_SPEC,
  components: {
    schemas: {
      Pet: {
        type: 'object',
        properties: {
          status: { $ref: '#/components/schemas/PetStatus' },
        },
      },
      PetStatus: {
        type: 'string',
        enum: ['available', 'sold'],
      },
    },
  },
};

const LARGE_ROUTED_SCHEMA_SPEC: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'Large routed schema fixture', version: '1.0.0' },
  paths: {
    '/orders/{orderId}': {
      get: {
        operationId: 'getOrder',
        parameters: [
          {
            name: 'orderId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': {
            description: 'An order with nested customer and line data',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Order' },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      CountryCode: {
        type: 'string',
        enum: ['US', 'CA', 'GB', 'DE', 'JP'],
      },
      AccountStatus: {
        type: ['string', 'null'],
        enum: ['active', 'suspended', 'closed'],
      },
      OrderStatus: {
        type: 'string',
        enum: ['draft', 'pending', 'paid', 'shipped', 'cancelled'],
      },
      PaymentCurrency: {
        type: 'string',
        enum: ['USD', 'CAD', 'GBP', 'EUR', 'JPY'],
      },
      Address: {
        type: 'object',
        required: ['line1', 'city', 'country'],
        properties: {
          line1: { type: 'string', minLength: 1 },
          line2: { type: ['string', 'null'] },
          city: { type: 'string' },
          region: { type: 'string' },
          postalCode: { type: 'string' },
          country: { $ref: '#/components/schemas/CountryCode' },
          coordinates: {
            type: 'object',
            properties: {
              latitude: { type: 'number', minimum: -90, maximum: 90 },
              longitude: { type: 'number', minimum: -180, maximum: 180 },
            },
          },
        },
      },
      Account: {
        type: 'object',
        required: ['id', 'email', 'status', 'addresses'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', format: 'email' },
          displayName: { type: 'string' },
          status: { $ref: '#/components/schemas/AccountStatus' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          addresses: {
            type: 'array',
            items: { $ref: '#/components/schemas/Address' },
          },
          labels: {
            type: 'array',
            items: { type: 'string' },
          },
          metadata: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
          preferences: {
            type: 'object',
            additionalProperties: {
              oneOf: [{ type: 'string' }, { type: 'boolean' }],
            },
          },
        },
      },
      Product: {
        type: 'object',
        required: ['sku', 'name', 'price', 'dimensions'],
        properties: {
          sku: { type: 'string' },
          name: { type: 'string' },
          description: { type: ['string', 'null'] },
          price: { type: 'number', minimum: 0 },
          currency: { $ref: '#/components/schemas/PaymentCurrency' },
          dimensions: {
            allOf: [
              {
                type: 'object',
                properties: {
                  width: { type: 'number' },
                  height: { type: 'number' },
                  depth: { type: 'number' },
                },
              },
              {
                type: 'object',
                required: ['unit'],
                properties: { unit: { enum: ['cm', 'in'] } },
              },
            ],
          },
          categories: {
            type: 'array',
            items: { type: 'string' },
          },
          images: {
            type: 'array',
            items: {
              type: 'object',
              required: ['url', 'kind'],
              properties: {
                url: { type: 'string', format: 'uri' },
                alt: { type: 'string' },
                kind: { enum: ['thumbnail', 'gallery', 'detail'] },
              },
            },
          },
        },
      },
      Order: {
        type: 'object',
        required: ['id', 'number', 'status', 'customer', 'lines', 'totals'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          number: { type: 'string' },
          status: { $ref: '#/components/schemas/OrderStatus' },
          customer: { $ref: '#/components/schemas/Account' },
          shippingAddress: { $ref: '#/components/schemas/Address' },
          billingAddress: { $ref: '#/components/schemas/Address' },
          lines: {
            type: 'array',
            items: {
              type: 'object',
              required: ['lineId', 'product', 'quantity', 'subtotal'],
              properties: {
                lineId: { type: 'string' },
                product: { $ref: '#/components/schemas/Product' },
                quantity: { type: 'integer', minimum: 1 },
                unitPrice: { type: 'number', minimum: 0 },
                subtotal: { type: 'number', minimum: 0 },
                discount: { type: 'number', minimum: 0 },
                notes: { type: ['string', 'null'] },
              },
            },
          },
          totals: {
            type: 'object',
            required: ['subtotal', 'tax', 'grandTotal'],
            properties: {
              subtotal: { type: 'number' },
              shipping: { type: 'number' },
              tax: { type: 'number' },
              discount: { type: 'number' },
              grandTotal: { type: 'number' },
              currency: { $ref: '#/components/schemas/PaymentCurrency' },
            },
          },
          payment: {
            oneOf: [
              {
                type: 'object',
                required: ['kind', 'last4'],
                properties: {
                  kind: { enum: ['card'] },
                  last4: { type: 'string', minLength: 4, maxLength: 4 },
                },
              },
              {
                type: 'object',
                required: ['kind', 'bankName'],
                properties: {
                  kind: { enum: ['bank-transfer'] },
                  bankName: { type: 'string' },
                },
              },
            ],
          },
          audit: {
            type: 'object',
            additionalProperties: true,
          },
        },
      },
    },
  },
};

const queryMethodOperation = {
  operationId: 'searchPets',
  requestBody: {
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            term: { type: 'string' },
          },
        },
      },
    },
  },
  responses: {
    '200': {
      description: 'Search results',
      content: {
        'application/json': {
          schema: {
            type: 'array',
            items: { $ref: '#/components/schemas/Pet' },
          },
        },
      },
    },
  },
} satisfies NonNullable<
  NonNullable<NonNullable<OpenApiDocument['paths']>[string]>['get']
>;

const QUERY_METHOD_SPEC = {
  openapi: '3.2.0',
  info: { title: 'Search API', version: '1.0.0' },
  paths: {
    '/search': {
      // OAS 3.2 QUERY is not on Scalar's OAS 3.1 PathItemObject.
      query: queryMethodOperation,
    } as NonNullable<OpenApiDocument['paths']>[string],
  },
  components: PETSTORE_SPEC.components,
} satisfies OpenApiDocument;

const createTempWorkspace = async () => {
  return mkdtemp(path.join(os.tmpdir(), 'orval-gen-spec-'));
};

it.each([
  ['both', true],
  ['both', false],
  ['httpResource', true],
] as const)(
  'avoids path argument collisions in the %s client (named: %s)',
  async (retrievalClient, useNamedParameters) => {
    const workspace = await createTempWorkspace();
    const money = { name: 'Money', importPath: './money' };
    const amount = { type: 'string', format: 'decimal' } as const;
    const text = { type: 'string' } as const;
    const responses = { 200: { description: 'OK' } };
    const spec: OpenApiDocument = {
      openapi: '3.0.3',
      info: { title: 'Prices', version: '1' },
      paths: {
        '/prices/{headers}/{headers2}/{encodedParams}/{filterParams}': {
          parameters: [
            { in: 'path', name: 'headers', required: true, schema: text },
            { in: 'path', name: 'headers2', required: true, schema: text },
            { in: 'path', name: 'filterParams', required: true, schema: text },
            {
              in: 'path',
              name: 'encodedParams',
              required: true,
              schema: amount,
            },
          ],
          get: {
            operationId: 'readPrice',
            parameters: [
              { in: 'header', name: 'X-Tenant', schema: text },
              { in: 'query', name: 'min', schema: amount },
            ],
            responses,
          },
          post: { operationId: 'savePrice', responses },
        },
      },
    };
    try {
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            client: 'angular',
            target: './api.ts',
            mode: 'split',
            baseUrl: {
              runtime: 'filterParams2',
              imports: [{ name: 'filterParams2', importPath: './config' }],
            },
            headers: true,
            override: {
              angular: { retrievalClient },
              useNamedParameters,
              requestOptions: false,
              formatType: {
                decimal: {
                  type: 'Money',
                  import: money,
                  encode: 'Money.encode',
                  encodeImport: money,
                },
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const read = (file: string) =>
        fs.readFileSync(path.join(workspace, file), 'utf8');
      const service = read('api.service.ts');
      const resource =
        retrievalClient === 'both' ? read('api.resource.ts') : service;
      expect(resource).toContain('${filterParams2}/prices/');
      if (retrievalClient === 'both') {
        expect(resource).toMatch(/import \{\s*Money\s*\} from '\.\/money'/);
        expect(service).toContain(
          'const filteredParams = filterParams(encodedParams,',
        );
        expect(service).toContain(
          useNamedParameters
            ? '{ headers: headers3, headers2, encodedParams: encodedParams2, filterParams: filterParams3 }: ReadPricePathParameters'
            : 'filterParams3: string',
        );
        expect(service).toContain(
          '${filterParams2}/prices/${headers3}/${headers2}/${Money.encode(encodedParams2)}/${filterParams3}',
        );
      }
      if (useNamedParameters) {
        expect(resource).toMatch(/pathParams\(\w*\)\?\.headers\}/);
        expect(resource).toMatch(
          /Money\.encode\(pathParams\(\w*\)!\.encodedParams\)/,
        );
        expect(resource).toMatch(/pathParams\(\w*\)\?\.filterParams\}/);
        expect(service).toContain(
          '{ headers, headers2, encodedParams, filterParams }: SavePricePathParameters',
        );
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
);

it('imports a formatType used only by inline models in single mode (#4739)', async () => {
  const workspace = await createTempWorkspace();
  try {
    const options = await normalizeOptions(
      {
        input: { target: LARGE_ROUTED_SCHEMA_SPEC },
        output: {
          target: './api.ts',
          client: 'fetch',
          override: {
            useDatesTransform: true,
            formatType: {
              'date-time': {
                type: 'DateTime',
                import: { name: 'DateTime', importPath: './datetime' },
                decode: 'parseDateTime',
                decodeImport: {
                  name: 'parseDateTime',
                  importPath: './datetime',
                },
              },
            },
          },
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    const code = await fs.promises.readFile(
      path.join(workspace, 'api.ts'),
      'utf8',
    );
    expect(code).toContain('createdAt?: DateTime');
    expect(
      code.match(/import type \{\s*DateTime\s*\} from '\.\/datetime'/g),
    ).toHaveLength(1);
    expect(code).toMatch(/import \{\s*parseDateTime\s*\} from '\.\/datetime'/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it('skips local factories and unused format types in single mode (#4739)', async () => {
  const workspace = await createTempWorkspace();
  try {
    const spec: OpenApiDocument = {
      ...PETSTORE_SPEC,
      components: {
        schemas: {
          Birthday: {
            type: 'string',
            format: 'date-time',
            const: '2026-01-01T00:00:00Z',
          },
          Owner: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              // Not a reference to the DateTime type.
              DateTime: {
                type: 'string',
                description: 'Shown as a DateTime',
                enum: ['DateTime'],
              },
            },
          },
          Pet: {
            type: 'object',
            required: ['owner'],
            properties: {
              owner: { $ref: '#/components/schemas/Owner' },
            },
          },
        },
      },
    };
    const options = await normalizeOptions(
      {
        input: { target: spec },
        output: {
          target: './api.ts',
          client: 'fetch',
          factoryMethods: { mode: 'single' },
          override: {
            formatType: {
              'date-time': {
                type: 'DateTime',
                import: { name: 'DateTime', importPath: './datetime' },
              },
            },
          },
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    const code = await fs.promises.readFile(
      path.join(workspace, 'api.ts'),
      'utf8',
    );
    expect(code).toContain('createOwner(');
    expect(code).toContain('2026-01-01T00:00:00Z');
    expect(code).not.toMatch(/^import /m);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

describe('formatType imports in a sibling schemas file (#4739)', () => {
  const spec: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'repro', version: '1' },
    paths: {
      '/item': {
        get: {
          operationId: 'getItem',
          tags: ['items'],
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Item' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Item: {
          type: 'object',
          required: ['createdAt'],
          properties: { createdAt: { type: 'string', format: 'date-time' } },
        },
      },
    },
  };

  const listFiles = async (dir: string): Promise<string[]> =>
    (await readdir(dir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));

  it.each([
    ['split', '.ts'],
    ['tags', '.ts'],
    ['tags-split', '.ts'],
    ['tags-operations', '.ts'],
    ['tags-operations-split', '.ts'],
    ['tags-operations-split', '.gen.ts'],
  ] as const)(
    'imports DateTime where %s mode writes Item (%s files)',
    async (mode, fileExtension) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: {
              target: './out/api.ts',
              mode,
              fileExtension,
              client: 'fetch',
              override: {
                useDatesTransform: true,
                formatType: {
                  'date-time': {
                    type: 'DateTime',
                    import: { name: 'DateTime', importPath: './datetime' },
                    decode: 'parseDateTime',
                    decodeImport: {
                      name: 'parseDateTime',
                      importPath: './datetime',
                    },
                  },
                },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);

        const datetime = path.join(workspace, 'out', 'datetime');
        const modelFiles: string[] = [];
        for (const file of await listFiles(workspace)) {
          const code = await fs.promises.readFile(file, 'utf8');
          if (!code.includes('createdAt: DateTime')) continue;
          modelFiles.push(file);
          let expected = path
            .relative(path.dirname(file), datetime)
            .replaceAll('\\', '/');
          if (!expected.startsWith('.')) expected = `./${expected}`;
          expect(
            code.match(
              new RegExp(
                String.raw`import type \{\s*DateTime\s*\} from '${expected.replaceAll('.', String.raw`\.`)}'`,
                'g',
              ),
            ),
            file,
          ).toHaveLength(1);
        }
        expect(modelFiles.length).toBeGreaterThan(0);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('imports DateTime in a single schemas file in another directory', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './out/api.ts',
            mode: 'split',
            schemas: { path: './schemas/model.ts', mode: 'single' },
            client: 'fetch',
            override: {
              formatType: {
                'date-time': {
                  type: 'DateTime',
                  import: { name: 'DateTime', importPath: './datetime' },
                },
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const code = await fs.promises.readFile(
        path.join(workspace, 'schemas', 'model.ts'),
        'utf8',
      );
      expect(code).toContain('createdAt: DateTime');
      expect(code).toMatch(
        /import type \{\s*DateTime\s*\} from '\.\.\/out\/datetime'/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('does not duplicate a header import in a single schemas file', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './out/api.ts',
            mode: 'split',
            schemas: { path: './schemas/model.ts', mode: 'single' },
            client: 'fetch',
            override: {
              header: () =>
                "import type { DateTime } from '../out/datetime';\n",
              formatType: {
                'date-time': {
                  type: 'DateTime',
                  import: { name: 'DateTime', importPath: './datetime' },
                },
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const code = await fs.promises.readFile(
        path.join(workspace, 'schemas', 'model.ts'),
        'utf8',
      );
      expect(code.match(/import type \{ DateTime \}/g)).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps relative imports stable in schemas-only single output', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            schemas: { path: './schemas/model.ts', mode: 'single' },
            client: 'fetch',
            override: {
              formatType: {
                'date-time': {
                  type: 'DateTime',
                  import: { name: 'DateTime', importPath: './datetime' },
                },
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const code = await fs.promises.readFile(
        path.join(workspace, 'schemas', 'model.ts'),
        'utf8',
      );
      expect(code).toMatch(
        /import type \{\s*DateTime\s*\} from '\.\/datetime'/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - inline Fetch headers helper', () => {
  const textPost = (operationId: string) => ({
    operationId,
    tags: ['pets'],
    requestBody: {
      required: true,
      content: { 'text/plain': { schema: { type: 'string' as const } } },
    },
    responses: { '204': { description: 'Saved' } },
  });
  const spec: OpenApiDocument = {
    ...PETSTORE_SPEC,
    paths: {
      '/pets': { post: textPost('savePet') },
      '/headers': { post: textPost('getHeaders') },
      '/status': {
        get: {
          operationId: 'getStatus',
          tags: ['status'],
          responses: { '204': { description: 'OK' } },
        },
      },
    },
  };

  it.each([
    { client: 'fetch', mode: 'single' },
    { client: 'fetch', mode: 'split' },
    { client: 'fetch', mode: 'tags' },
    { client: 'fetch', mode: 'tags-split' },
    { client: 'fetch', mode: 'tags-operations' },
    { client: 'fetch', mode: 'tags-operations-split' },
    { client: 'react-query', mode: 'single' },
    { client: 'swr', mode: 'single' },
  ] as const)(
    'shares the helper in $client $mode output',
    async ({ client, mode }) => {
      const workspace = await createTempWorkspace();

      try {
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: {
              target: './endpoints.ts',
              client,
              httpClient: 'fetch',
              mode,
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);

        const files = (await readdir(workspace, { recursive: true })).filter(
          (file) => file.endsWith('.ts'),
        );
        const contents = await Promise.all(
          files.map((file) =>
            fs.promises.readFile(path.join(workspace, file), 'utf8'),
          ),
        );
        const implementation = contents.join('\n');

        // The operation keeps its public name and both requests use the helper.
        expect(implementation).toContain('export const getHeaders =');
        expect(
          implementation.match(/^\s*(?:export )?const getHeaders2 =/gm),
        ).toHaveLength(1);
        expect(
          implementation.match(
            /headers: getHeaders2\([^\n]+options\?\.headers\)/g,
          ),
        ).toHaveLength(2);
        expect(implementation).not.toContain('orval:fetch-headers');
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('generateSpec - inline Fetch JSON request options helper', () => {
  const responses = { '204': { description: 'OK' } };
  const request = (
    operationId: string,
    contentType = 'application/json',
    schema: OpenApiMediaTypeObject['schema'] = { type: 'string' },
    tag = 'mixed',
  ) => ({
    operationId,
    tags: [tag],
    requestBody: { required: true, content: { [contentType]: { schema } } },
    responses,
  });
  const spec: OpenApiDocument = {
    ...PETSTORE_SPEC,
    paths: {
      '/mixed': {
        post: request('createPet'),
        put: request('jsonRequestOptions2'),
        get: { operationId: 'getPet', tags: ['mixed'], responses },
      },
      '/text': { post: request('saveText', 'text/plain') },
      '/upload': {
        post: request('uploadPet', 'multipart/form-data', {
          type: 'object',
          properties: { name: { type: 'string' } },
        }),
      },
      '/vendor': { post: request('saveVendor', 'application/vnd.pet+json') },
      '/configured': { post: request('saveConfigured') },
      '/stream': {
        post: {
          ...request('streamPets'),
          responses: {
            '200': {
              description: 'Pet stream',
              content: {
                'application/x-ndjson': { schema: { type: 'string' } },
              },
            },
          },
        },
      },
      '/single': {
        post: request('saveOne', 'application/json', undefined, 'single'),
        put: request(
          'saveOneVendor',
          'application/vnd.pet+json',
          undefined,
          'single',
        ),
      },
      '/status': {
        get: { operationId: 'getStatus', tags: ['status'], responses },
      },
    },
  };
  let workspace: string;

  beforeAll(async () => {
    workspace = await createTempWorkspace();
    const serializerPath = './serializers.ts';
    await outputFile(
      path.join(workspace, serializerPath),
      `export const jsonRequestOptions = (params: Record<string, string>) => new URLSearchParams(params).toString();
export const getHeaders = jsonRequestOptions;`,
    );
    const options = await normalizeOptions(
      {
        input: { target: spec },
        output: {
          target: './endpoints.ts',
          client: 'fetch',
          mode: 'tags-split',
          override: {
            operations: {
              createPet: {
                paramsSerializer: {
                  path: serializerPath,
                  name: 'jsonRequestOptions',
                },
              },
              jsonRequestOptions2: {
                paramsSerializer: { path: serializerPath, name: 'getHeaders' },
              },
              saveConfigured: {
                requestOptions: { headers: { 'X-Configured': 'static' } },
              },
            },
          },
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    if (workspace) await rm(workspace, { recursive: true, force: true });
  });

  it('shares one private helper only in modules with multiple eligible operations', async () => {
    const [mixed, single, status] = await Promise.all(
      ['mixed', 'single', 'status'].map((tag) =>
        fs.promises.readFile(path.join(workspace, tag, `${tag}.ts`), 'utf8'),
      ),
    );

    const declarations = [
      ...mixed.matchAll(/^(?:const|function) (jsonRequestOptions\w*)\b/gm),
    ];
    expect(declarations).toHaveLength(1);
    const helperName = declarations[0][1];
    // Neither operation has query parameters, so both serializers stay unimported.
    expect(mixed).not.toMatch(/^import\b.*serializers/m);
    expect(helperName).toBe('jsonRequestOptions3');
    expect(mixed).toContain('export const jsonRequestOptions2 =');
    expect(mixed).toContain('const getHeaders2 =');
    expect(single).toContain('const getHeaders =');
    expect(mixed.match(new RegExp(`\\b${helperName}\\b`, 'g'))).toHaveLength(3);
    // Vendor JSON, configured and streaming requests still serialize inline.
    expect(mixed.match(/JSON\.stringify\(/g)).toHaveLength(4);

    expect(single).not.toMatch(/\bjsonRequestOptions\w*\b/);
    expect(single.match(/JSON\.stringify\(/g)).toHaveLength(2);
    expect(status).not.toMatch(/\bjsonRequestOptions\w*\b|JSON\.stringify\(/);
    expect(mixed + single + status).not.toContain('orval:fetch-json-options');
  });

  it('preserves request behavior and propagates the original serialization error', async () => {
    type SendBody = (body: unknown, options?: RequestInit) => Promise<unknown>;
    const client = await dynamicImport<{
      createPet: SendBody;
      jsonRequestOptions2: SendBody;
      saveText: SendBody;
      uploadPet: SendBody;
      saveVendor: SendBody;
      saveConfigured: SendBody;
      getPet: () => Promise<unknown>;
      streamPets: SendBody;
    }>('./mixed/mixed.ts', workspace, false);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(new Response(null, { status: 204 })),
      );
    vi.stubGlobal('fetch', fetchMock);

    const toJSON = vi.fn(() => 'pet');
    const signal = new AbortController().signal;
    await client.createPet(
      { toJSON },
      {
        method: 'DELETE',
        body: 'ignored',
        headers: new Headers({ 'content-type': 'application/custom' }),
        signal,
      },
    );
    await client.jsonRequestOptions2('replacement');
    await client.saveText('plain');
    await client.uploadPet({ name: 'upload' });
    await client.saveVendor('vendor');
    await client.saveConfigured('configured', {
      headers: { 'x-configured': 'caller' },
    });
    await client.getPet();
    await client.streamPets('stream');

    expect(toJSON).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(signal);
    const multipartBody = fetchMock.mock.calls[3][1]?.body;
    expect(multipartBody).toBeInstanceOf(FormData);
    expect((multipartBody as FormData).get('name')).toBe('upload');
    expect(
      fetchMock.mock.calls.map(([, options]) => [
        options?.method,
        options?.body,
        new Headers(options?.headers).get('content-type'),
      ]),
    ).toEqual([
      ['POST', '"pet"', 'application/custom'],
      ['PUT', '"replacement"', 'application/json'],
      ['POST', 'plain', 'text/plain'],
      ['POST', multipartBody, null],
      ['POST', '"vendor"', 'application/vnd.pet+json'],
      ['POST', '"configured"', 'application/json'],
      ['GET', undefined, null],
      ['POST', '"stream"', 'application/json'],
    ]);
    expect(
      new Headers(fetchMock.mock.calls[5][1]?.headers).get('x-configured'),
    ).toBe('caller');
    expect(new Headers(fetchMock.mock.calls[7][1]?.headers).get('accept')).toBe(
      'application/x-ndjson',
    );

    fetchMock.mockClear();
    const error = new Error('could not serialize body');
    await expect(
      client.createPet({
        toJSON() {
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('generateSpec - inline Fetch optional JSON request bodies (#5183)', () => {
  const operation = (operationId: string) => ({
    operationId,
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object' as const,
            properties: {
              ids: {
                type: 'array' as const,
                items: { type: 'integer' as const },
              },
            },
          },
        },
      },
    },
    responses: { '204': { description: 'No content' } },
  });

  it.each([1, 2])(
    'omits Content-Type when the body is omitted (%d optional JSON operation(s))',
    async (operationCount) => {
      const workspace = await createTempWorkspace();
      try {
        const spec: OpenApiDocument = {
          openapi: '3.1.0',
          info: { title: 'Documents', version: '1.0.0' },
          paths: {
            '/documents': {
              delete: operation('deleteDocuments'),
              ...(operationCount > 1
                ? { post: operation('createDocuments') }
                : {}),
            },
          },
        };
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: { target: './endpoints.ts', client: 'fetch' },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const source = await fs.promises.readFile(
          path.join(workspace, 'endpoints.ts'),
          'utf8',
        );

        if (operationCount > 1) {
          expect(source).toContain('const jsonRequestOptions =');
          expect(source).toContain('body === undefined ? {} :');
        } else {
          expect(source).not.toContain('jsonRequestOptions');
          expect(source).toContain('deleteDocumentsBody === undefined ? {} :');
        }

        const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
          Promise.resolve(new Response(null, { status: 204 })),
        );
        vi.stubGlobal('fetch', fetchMock);
        const client = await dynamicImport<{
          deleteDocuments: (
            body?: { ids?: number[] },
            options?: RequestInit,
          ) => Promise<unknown>;
        }>('./endpoints.ts', workspace, false);

        await client.deleteDocuments();
        const omitted = new Request(
          'https://example.com',
          fetchMock.mock.calls[0]?.[1],
        );
        expect(omitted.headers.get('content-type')).toBeNull();
        expect(omitted.body).toBeNull();

        await client.deleteDocuments({ ids: [1, 2] });
        const sent = new Request(
          'https://example.com',
          fetchMock.mock.calls[1]?.[1],
        );
        expect(sent.headers.get('content-type')).toBe('application/json');
        expect(await sent.text()).toBe('{"ids":[1,2]}');
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('generateSpec - Fetch binary and JSON success responses', () => {
  const jsonContent = {
    'application/json': {
      schema: {
        type: 'object',
        required: ['jobId'],
        properties: {
          jobId: { type: 'string' },
          readyAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  } satisfies Record<string, OpenApiMediaTypeObject>;
  const binaryContent = {
    'application/octet-stream': {
      schema: { type: 'string', format: 'binary' },
    },
  } satisfies Record<string, OpenApiMediaTypeObject>;
  const responses200 = {
    'binary only': { content: binaryContent, reference: false },
    'mixed inline': {
      content: { ...binaryContent, ...jsonContent },
      reference: false,
    },
    'mixed reference, binary first': {
      content: { ...binaryContent, ...jsonContent },
      reference: true,
    },
    'mixed reference, JSON first': {
      content: { ...jsonContent, ...binaryContent },
      reference: true,
    },
  };
  const spec = (
    response200: keyof typeof responses200,
    include202 = true,
    include204 = false,
  ): OpenApiDocument => {
    const { content, reference } = responses200[response200];
    const ready: OpenApiResponseObject = {
      description: 'The file is ready',
      content,
    };
    return {
      openapi: '3.1.0',
      info: { title: 'Downloads', version: '1.0.0' },
      paths: {
        '/download': {
          get: {
            operationId: 'download',
            responses: {
              '200': reference
                ? { $ref: '#/components/responses/DownloadReady' }
                : ready,
              ...(include202
                ? {
                    '202': {
                      description: 'The file is being prepared',
                      content: jsonContent,
                    },
                  }
                : {}),
              ...(include204
                ? { '204': { description: 'No file available' } }
                : {}),
            },
          },
        },
      },
      ...(reference
        ? { components: { responses: { DownloadReady: ready } } }
        : {}),
    };
  };

  it.each([
    ['inline', false],
    ['inline', true],
    ['shared', false],
    ['shared', true],
  ] as const)(
    'keeps a declared 204 response body absent in the %s runtime (JSON status: %s)',
    async (runtimeImplementationStyle, include202) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: { target: spec('binary only', include202, true) },
            output: {
              target: './endpoints.ts',
              client: 'fetch',
              override: { fetch: { runtimeImplementationStyle } },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const { download } = await dynamicImport<{
          download: () => Promise<{ data: unknown; status: number }>;
        }>('./endpoints.ts', workspace, false);
        vi.stubGlobal(
          'fetch',
          vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(new Response(null, { status: 204 }))
            .mockResolvedValueOnce(new Response(null, { status: 205 })),
        );

        await expect(download()).resolves.toMatchObject({
          status: 204,
          data: undefined,
        });
        await expect(download()).resolves.toMatchObject({
          status: 205,
          data: null,
        });
      } finally {
        vi.unstubAllGlobals();
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it.each(
    (
      [
        { runtimeImplementationStyle: 'inline', forceSuccessResponse: false },
        { runtimeImplementationStyle: 'inline', forceSuccessResponse: true },
        { runtimeImplementationStyle: 'shared', forceSuccessResponse: false },
        { runtimeImplementationStyle: 'shared', forceSuccessResponse: true },
      ] as const
    ).flatMap((options) =>
      (Object.keys(responses200) as (keyof typeof responses200)[]).map(
        (response200) => ({ ...options, response200 }),
      ),
    ),
  )(
    'decodes $runtimeImplementationStyle responses with forceSuccessResponse $forceSuccessResponse and response 200 $response200',
    async ({
      runtimeImplementationStyle,
      forceSuccessResponse,
      response200,
    }) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: { target: spec(response200) },
            output: {
              target: './endpoints.ts',
              client: 'fetch',
              override: {
                fetch: { runtimeImplementationStyle, forceSuccessResponse },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const { download } = await dynamicImport<{
          download: () => Promise<{ data: unknown; status: number }>;
        }>('./endpoints.ts', workspace, false);

        const bytes = new Uint8Array([0, 0xff, 0x80, 0x41]);
        const pending = { jobId: 'job-1' };
        const jsonResponse = (status: number) =>
          new Response(JSON.stringify(pending), {
            status,
            headers: { 'Content-Type': 'Application/JSON; charset=UTF-8' },
          });
        const fetchMock = vi
          .fn<typeof fetch>()
          .mockResolvedValueOnce(
            new Response(bytes, {
              status: 200,
              headers: { 'Content-Type': 'application/octet-stream' },
            }),
          )
          .mockResolvedValueOnce(jsonResponse(202));
        vi.stubGlobal('fetch', fetchMock);

        const binary = await download();
        expect(binary.status).toBe(200);
        expect(binary.data).toBeInstanceOf(Blob);
        expect(
          new Uint8Array(await (binary.data as Blob).arrayBuffer()),
        ).toEqual(bytes);
        await expect(download()).resolves.toMatchObject({
          status: 202,
          data: pending,
        });
        if (response200 !== 'binary only') {
          fetchMock.mockResolvedValueOnce(jsonResponse(200));
          await expect(download()).resolves.toMatchObject({
            status: 200,
            data: pending,
          });
        }
      } finally {
        vi.unstubAllGlobals();
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it.each(['inline', 'shared'] as const)(
    'converts dates on a negotiated JSON response in the %s runtime',
    async (runtimeImplementationStyle) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: { target: spec('mixed reference, JSON first', false) },
            output: {
              target: './endpoints.ts',
              client: 'fetch',
              override: {
                useDatesTransform: true,
                fetch: { runtimeImplementationStyle },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const { download } = await dynamicImport<{
          download: () => Promise<{ data: unknown; status: number }>;
        }>('./endpoints.ts', workspace, false);
        const readyAt = '2026-11-25T12:00:00Z';
        vi.stubGlobal(
          'fetch',
          vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({ jobId: 'job-1', readyAt })),
        );

        await expect(download()).resolves.toMatchObject({
          status: 200,
          data: { jobId: 'job-1', readyAt: new Date(readyAt) },
        });
      } finally {
        vi.unstubAllGlobals();
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe.each(['inline', 'shared'] as const)(
  'generateSpec - Fetch referenced JSON and text responses (%s runtime)',
  (runtimeImplementationStyle) => {
    it('uses the schema output for validated text-first response components', async () => {
      const workspace = await mkdtemp(
        path.resolve(import.meta.dirname, '../../../tests/.orval-response-'),
      );
      try {
        const options = await normalizeOptions(
          {
            input: {
              target: {
                openapi: '3.1.0',
                info: { title: 'Reports', version: '1.0.0' },
                paths: {
                  '/report': {
                    get: {
                      operationId: 'getReport',
                      responses: {
                        '200': { $ref: '#/components/responses/Report' },
                      },
                    },
                  },
                },
                components: {
                  responses: {
                    Report: {
                      description: 'Report',
                      content: {
                        'text/plain': { schema: { type: 'string' } },
                        'application/json': {
                          schema: {
                            type: 'object',
                            properties: {
                              message: { type: 'string', default: 'Ready' },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            output: {
              target: './endpoints.ts',
              schemas: { path: './model', type: 'zod' },
              client: 'fetch',
              override: {
                fetch: { runtimeImplementationStyle, runtimeValidation: true },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const output = await fs.promises.readFile(
          path.join(workspace, 'endpoints.ts'),
          'utf8',
        );
        expect(output).toMatch(/(?:data|200): ReportResponseOutput\b/);
        const { getReport } = await dynamicImport<{
          getReport: () => Promise<{ data: unknown }>;
        }>('./endpoints.ts', workspace, false);
        vi.stubGlobal(
          'fetch',
          vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(Response.json({}))
            .mockResolvedValueOnce(new Response('Ready')),
        );
        await expect(getReport()).resolves.toMatchObject({
          data: { message: 'Ready' },
        });
        await expect(getReport()).resolves.toMatchObject({ data: 'Ready' });
      } finally {
        vi.unstubAllGlobals();
        await rm(workspace, { recursive: true, force: true });
      }
    });

    it.each([
      [false, 'json'],
      [true, 'json'],
      [false, 'text'],
      [true, 'text'],
    ] as const)(
      'decodes both representations with forceSuccessResponse %s and %s first',
      async (forceSuccessResponse, firstRepresentation) => {
        const json = {
          schema: {
            type: 'object',
            properties: { message: { type: 'string' } },
          },
        } satisfies OpenApiMediaTypeObject;
        const text = {
          schema: { type: 'string' },
        } satisfies OpenApiMediaTypeObject;
        const content =
          firstRepresentation === 'json'
            ? { 'application/json': json, 'text/plain': text }
            : { 'text/plain': text, 'application/json': json };
        const spec: OpenApiDocument = {
          openapi: '3.1.0',
          info: { title: 'Reports', version: '1.0.0' },
          paths: {
            '/report': {
              get: {
                operationId: 'getReport',
                responses: {
                  '200': { $ref: '#/components/responses/Report' },
                  '204': { $ref: '#/components/responses/Report' },
                  '205': { $ref: '#/components/responses/Report' },
                  '304': { $ref: '#/components/responses/Unavailable' },
                  '503': { $ref: '#/components/responses/Unavailable' },
                },
              },
            },
          },
          components: {
            responses: {
              Report: {
                description: 'Report',
                content,
              },
              Unavailable: {
                description: 'Unavailable',
                content,
              },
            },
          },
        };
        const workspace = await createTempWorkspace();
        try {
          const options = await normalizeOptions(
            {
              input: { target: spec },
              output: {
                target: './endpoints.ts',
                client: 'fetch',
                override: {
                  fetch: { runtimeImplementationStyle, forceSuccessResponse },
                },
              },
            },
            workspace,
          );
          await generateSpec(workspace, options);
          const { getReport } = await dynamicImport<{
            getReport: () => Promise<{ data: unknown; status: number }>;
          }>('./endpoints.ts', workspace, false);
          const report = { message: 'Sales report' };
          const unavailable = { message: 'Report unavailable' };
          vi.stubGlobal(
            'fetch',
            vi
              .fn<typeof fetch>()
              .mockResolvedValueOnce(Response.json(report))
              .mockResolvedValueOnce(new Response('Sales report'))
              .mockResolvedValueOnce(
                Response.json(unavailable, { status: 503 }),
              )
              .mockResolvedValueOnce(
                new Response('Report unavailable', { status: 503 }),
              )
              .mockResolvedValueOnce(
                new Response('', {
                  status: 503,
                  headers: { 'Content-Type': 'text/plain' },
                }),
              )
              .mockResolvedValueOnce(
                new Response('', {
                  status: 503,
                  headers: { 'Content-Type': 'application/json' },
                }),
              ),
          );
          await expect(getReport()).resolves.toMatchObject({
            status: 200,
            data: report,
          });
          await expect(getReport()).resolves.toMatchObject({
            status: 200,
            data: 'Sales report',
          });
          if (forceSuccessResponse) {
            await expect(getReport()).rejects.toMatchObject({
              status: 503,
              info: unavailable,
            });
            await expect(getReport()).rejects.toMatchObject({
              status: 503,
              info: 'Report unavailable',
            });
            await expect(getReport()).rejects.toMatchObject({
              status: 503,
              info: '',
            });
            await expect(getReport()).rejects.toMatchObject({
              status: 503,
              info: {},
            });
          } else {
            await expect(getReport()).resolves.toMatchObject({
              status: 503,
              data: unavailable,
            });
            await expect(getReport()).resolves.toMatchObject({
              status: 503,
              data: 'Report unavailable',
            });
            await expect(getReport()).resolves.toMatchObject({
              status: 503,
              data: '',
            });
            await expect(getReport()).resolves.toMatchObject({
              status: 503,
              data: {},
            });
          }
          for (const status of [204, 205, 304]) {
            for (const [contentType, expected] of [
              ['Text/Plain; charset=UTF-8', ''],
              ['application/json', {}],
              [undefined, {}],
            ] as const) {
              vi.mocked(fetch).mockResolvedValueOnce(
                new Response(null, {
                  status,
                  ...(contentType
                    ? { headers: { 'Content-Type': contentType } }
                    : {}),
                }),
              );
              if (forceSuccessResponse && status === 304) {
                await expect(getReport()).rejects.toHaveProperty(
                  'info',
                  expected,
                );
              } else {
                const response = await getReport();
                expect(response.status).toBe(status);
                expect(response.data).toEqual(expected);
              }
            }
          }
        } finally {
          vi.unstubAllGlobals();
          await rm(workspace, { recursive: true, force: true });
        }
      },
    );

    it('keeps error representations out of forced-success decoding', async () => {
      const spec: OpenApiDocument = {
        openapi: '3.1.0',
        info: { title: 'Reports', version: '1.0.0' },
        paths: {
          '/report': {
            get: {
              operationId: 'getReport',
              responses: {
                '200': {
                  description: 'Report',
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: { id: { type: 'integer' } },
                      },
                    },
                  },
                },
                '400': { $ref: '#/components/responses/BadRequest' },
              },
            },
          },
        },
        components: {
          responses: {
            BadRequest: {
              description: 'Bad request',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { message: { type: 'string' } },
                  },
                },
                'text/plain': { schema: { type: 'string' } },
              },
            },
          },
        },
      };
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: {
              target: './endpoints.ts',
              client: 'fetch',
              override: {
                fetch: {
                  runtimeImplementationStyle,
                  forceSuccessResponse: true,
                },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const { getReport } = await dynamicImport<{
          getReport: () => Promise<{ data: unknown; status: number }>;
        }>('./endpoints.ts', workspace, false);
        // A byte body carries no implicit Content-Type.
        const untyped = (body: string, status: number) =>
          new Response(new TextEncoder().encode(body), { status });
        vi.stubGlobal(
          'fetch',
          vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(untyped('{"id":1}', 200))
            .mockResolvedValueOnce(
              Response.json({ message: 'Invalid' }, { status: 400 }),
            )
            .mockResolvedValueOnce(new Response('Invalid', { status: 400 })),
        );
        await expect(getReport()).resolves.toMatchObject({
          status: 200,
          data: { id: 1 },
        });
        await expect(getReport()).rejects.toMatchObject({
          status: 400,
          info: { message: 'Invalid' },
        });
        await expect(getReport()).rejects.toMatchObject({
          status: 400,
          info: 'Invalid',
        });
      } finally {
        vi.unstubAllGlobals();
        await rm(workspace, { recursive: true, force: true });
      }
    });
  },
);

describe.each(['inline', 'shared'] as const)(
  'generateSpec - Fetch forceSuccessResponse errors (%s runtime)',
  (runtimeImplementationStyle) => {
    const spec: OpenApiDocument = {
      ...PETSTORE_SPEC,
      paths: {
        '/pets': {
          get: {
            operationId: 'listPets',
            responses: {
              ...PETSTORE_SPEC.paths?.['/pets']?.get?.responses,
              '503': {
                description: 'Service unavailable',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { message: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    let workspace: string;
    let listPets: () => Promise<unknown>;

    beforeAll(async () => {
      workspace = await createTempWorkspace();
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './endpoints.ts',
            client: 'fetch',
            override: {
              fetch: { runtimeImplementationStyle, forceSuccessResponse: true },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      ({ listPets } = await dynamicImport<{ listPets: typeof listPets }>(
        './endpoints.ts',
        workspace,
        false,
      ));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });
    afterAll(async () => {
      if (workspace) await rm(workspace, { recursive: true, force: true });
    });

    const respondWith = (response: Response) => {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response));
    };

    it.each([
      [503, 'text/html', '<html>Service unavailable</html>'],
      [502, 'application/json', '{"message":'],
    ])(
      'preserves HTTP status %s for an invalid JSON error body (%s)',
      async (status, contentType, body) => {
        respondWith(
          new Response(body, {
            status,
            headers: { 'Content-Type': contentType },
          }),
        );

        const failure = await listPets().catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        expect(failure).toHaveProperty('status', status);
        const error = failure as Error & { info?: unknown };
        expect(error.cause).toBeInstanceOf(SyntaxError);
        expect(error.info).toBeUndefined();
      },
    );

    it('preserves a structured HTTP error body', async () => {
      const info = { message: 'Service unavailable' };
      respondWith(Response.json(info, { status: 503 }));

      await expect(listPets()).rejects.toMatchObject({ status: 503, info });
    });

    it('still rejects an invalid JSON success body with SyntaxError', async () => {
      respondWith(
        new Response('{"name":', {
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      await expect(listPets()).rejects.toThrow(SyntaxError);
    });

    it.each([
      { name: 'read failure', error: new Error('Connection lost') },
      { name: 'abort', error: new DOMException('Aborted', 'AbortError') },
    ])('propagates a body $name unchanged', async ({ error }) => {
      const body = new ReadableStream({
        start(controller) {
          controller.error(error);
        },
      });
      respondWith(
        new Response(body, {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      await expect(listPets()).rejects.toBe(error);
    });
  },
);

describe('generateSpec - per-operation mutators', () => {
  const get = (
    operationId: string,
    response: OpenApiResponseObject | OpenApiReferenceObject,
    tags: string[] = [],
  ) => ({ get: { operationId, tags, responses: { '200': response } } });
  const download = { $ref: '#/components/responses/Attachment' };
  const spec: OpenApiDocument = {
    ...PETSTORE_SPEC,
    paths: {
      ...PETSTORE_SPEC.paths,
      '/files/{id}': {
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        ...get('downloadFile', download, ['files']),
      },
      '/record': get('getRecord', {
        description: 'Versioned record',
        headers: { ETag: { schema: { type: 'string' } } },
      }),
      '/tagged': get('taggedFile', download, ['special']),
      '/explicit': get('explicitFile', download, ['special']),
      '/retired': {
        get: { ...get('retiredFile', download).get, deprecated: true },
      },
    },
    components: {
      ...PETSTORE_SPEC.components,
      responses: {
        Attachment: { $ref: '#/components/responses/Binary' },
        Binary: {
          description: 'Download',
          content: {
            'application/octet-stream': {
              schema: { type: 'string', format: 'binary' },
            },
          },
        },
      },
    },
  };

  it.each([false, true])(
    'routes calls by response and keeps explicit overrides (global mutator: %s)',
    async (withGlobalMutator) => {
      const workspace = await createTempWorkspace();
      const file = './transports.ts';
      const selected: string[] = [];
      try {
        await outputFile(
          path.join(workspace, 'sdk', file),
          `export default (url: string) => 'binary:' + url;
           export const versioned = (url: string) => 'etag:' + url;
           export const tagged = (url: string) => 'tag:' + url;
           export const explicit = (url: string) => 'operation:' + url;
           export const fallback = (url: string) => 'global:' + url;`,
        );
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: {
              workspace: './sdk',
              target: './endpoints.ts',
              client: 'fetch',
              override: {
                ...(withGlobalMutator
                  ? { mutator: { path: file, name: 'fallback' } }
                  : {}),
                useDeprecatedOperations: false,
                mutatorForOperation: (operation) => {
                  selected.push(operation.operationId);
                  const response = operation.responses['200'];
                  if (response?.content?.['application/octet-stream']) {
                    expect(operation).toMatchObject({
                      verb: 'get',
                      path: '/files/{id}',
                      tags: ['files'],
                    });
                    return file;
                  }
                  if (response?.headers?.ETag) {
                    return { path: file, name: 'versioned' };
                  }
                },
                tags: { special: { mutator: { path: file, name: 'tagged' } } },
                operations: {
                  explicitFile: { mutator: { path: file, name: 'explicit' } },
                },
              },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);
        const client = await dynamicImport<{
          listPets: () => Promise<unknown>;
          downloadFile: (id: string) => Promise<string>;
          getRecord: () => Promise<string>;
          taggedFile: () => Promise<string>;
          explicitFile: () => Promise<string>;
        }>('./sdk/endpoints.ts', workspace, false);
        vi.stubGlobal(
          'fetch',
          vi.fn<typeof fetch>().mockResolvedValue(Response.json([])),
        );

        expect(selected.toSorted()).toEqual([
          'downloadFile',
          'getRecord',
          'listPets',
        ]);
        await expect(client.downloadFile('a')).resolves.toBe('binary:/files/a');
        await expect(client.getRecord()).resolves.toBe('etag:/record');
        await expect(client.taggedFile()).resolves.toBe('tag:/tagged');
        await expect(client.explicitFile()).resolves.toBe(
          'operation:/explicit',
        );
        if (withGlobalMutator) {
          await expect(client.listPets()).resolves.toBe('global:/pets');
        } else {
          await expect(client.listPets()).resolves.toMatchObject({
            status: 200,
            data: [],
          });
        }
      } finally {
        vi.unstubAllGlobals();
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ['fetch', './src/fallback.ts'],
    ['fetch', '@/fallback'],
    ['axios-functions', './src/fallback.ts'],
    ['axios-functions', '@/fallback'],
  ] as const)(
    'replaces the whole global mutator with a tag or operation mutator (%s, %s)',
    async (client, globalPath) => {
      const workspace = await createTempWorkspace();
      try {
        await outputFile(
          path.join(workspace, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: { paths: { '@/*': ['./src/*'] } },
          }),
        );
        await outputFile(
          path.join(workspace, 'src/fallback.ts'),
          `export const fallback = (url: string) => url;`,
        );
        await outputFile(
          path.join(workspace, 'tagged.ts'),
          `export default (url: string) => url;`,
        );
        await outputFile(
          path.join(workspace, 'explicit.ts'),
          `export const explicit = (url: string) => url;`,
        );
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: {
              target: './endpoints.ts',
              client,
              override: {
                mutator: { path: globalPath, name: 'fallback' },
                tags: { special: { mutator: './tagged.ts' } },
                operations: {
                  explicitFile: {
                    mutator: { path: './explicit.ts', name: 'explicit' },
                  },
                },
              },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);
        const generated = await fs.promises.readFile(
          path.join(workspace, 'endpoints.ts'),
          'utf8',
        );

        expect(generated).toContain(
          `import { fallback } from '${globalPath.replace('.ts', '')}';`,
        );
        expect(generated).toContain(
          `import taggedFileMutator from './tagged';`,
        );
        expect(generated).toContain(`import { explicit } from './explicit';`);
        expect(generated).toMatch(/return taggedFileMutator[<(]/);
        expect(generated).toMatch(/return explicit[<(]/);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it.each(['fetch', 'axios-functions'] as const)(
    'aliases mutators with the same export name from different files (%s, #5154)',
    async (client) => {
      const workspace = await createTempWorkspace();
      try {
        await outputFile(
          path.join(workspace, 'm/a.ts'),
          `export const customA = (url: string) => 'a:' + url;`,
        );
        await outputFile(
          path.join(workspace, 'm/b.ts'),
          `export const customA = (url: string) => 'b:' + url;`,
        );
        await outputFile(
          path.join(workspace, 'm/c.ts'),
          `export const customA2 = (url: string) => 'c:' + url;`,
        );
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: {
              target: './endpoints.ts',
              client,
              override: {
                operations: {
                  downloadFile: {
                    mutator: { path: './m/a.ts', name: 'customA' },
                  },
                  taggedFile: {
                    mutator: { path: './m/b.ts', name: 'customA' },
                  },
                  explicitFile: {
                    mutator: { path: './m/c.ts', name: 'customA2' },
                  },
                  getRecord: {
                    mutator: { path: './m/a.ts', name: 'customA' },
                  },
                },
              },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);
        const generated = await fs.promises.readFile(
          path.join(workspace, 'endpoints.ts'),
          'utf8',
        );

        expect(
          generated.match(/import \{ customA \} from '\.\/m\/a';/g),
        ).toHaveLength(1);
        expect(generated).toContain(
          `import { customA as customA3 } from './m/b';`,
        );
        expect(generated).toContain(`import { customA2 } from './m/c';`);
        const downloadBlock = generated.slice(
          generated.indexOf('export const downloadFile'),
          generated.indexOf('export const getRecord'),
        );
        const recordBlock = generated.slice(
          generated.indexOf('export const getRecord'),
          generated.indexOf('export const taggedFile'),
        );
        const taggedBlock = generated.slice(
          generated.indexOf('export const taggedFile'),
          generated.indexOf('export const explicitFile'),
        );
        const explicitBlock = generated.slice(
          generated.indexOf('export const explicitFile'),
        );
        expect(downloadBlock).toMatch(/return customA[<(]/);
        expect(recordBlock).toMatch(/return customA[<(]/);
        expect(taggedBlock).toMatch(/return customA3[<(]/);
        expect(explicitBlock).toMatch(/return customA2[<(]/);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('aliases colliding mutators per tag file in tags-split mode (#5154)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(
        path.join(workspace, 'm/a.ts'),
        `export const customA = (url: string) => 'a:' + url;`,
      );
      await outputFile(
        path.join(workspace, 'm/b.ts'),
        `export const customA = (url: string) => 'b:' + url;`,
      );
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            client: 'axios-functions',
            override: {
              operations: {
                taggedFile: {
                  mutator: { path: './m/a.ts', name: 'customA' },
                },
                explicitFile: {
                  mutator: { path: './m/b.ts', name: 'customA' },
                },
                downloadFile: {
                  mutator: { path: './m/b.ts', name: 'customA' },
                },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const specialFile = await fs.promises.readFile(
        path.join(workspace, 'special/special.ts'),
        'utf8',
      );
      const filesFile = await fs.promises.readFile(
        path.join(workspace, 'files/files.ts'),
        'utf8',
      );

      expect(specialFile).toContain(`import { customA } from '.././m/a';`);
      expect(specialFile).toContain(
        `import { customA as customA2 } from '.././m/b';`,
      );
      expect(specialFile).toMatch(/return customA[<(]/);
      expect(specialFile).toMatch(/return customA2[<(]/);
      expect(filesFile).toContain(`import { customA } from '.././m/b';`);
      expect(filesFile).not.toContain('customA2');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('aliases colliding mutators across tags when client is mcp (#5154)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(
        path.join(workspace, 'm/a.ts'),
        `export const customA = (url: string) => 'a:' + url;`,
      );
      await outputFile(
        path.join(workspace, 'm/b.ts'),
        `export const customA = (url: string) => 'b:' + url;`,
      );
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './handlers.ts',
            mode: 'single',
            client: 'mcp',
            override: {
              operations: {
                taggedFile: {
                  mutator: { path: './m/a.ts', name: 'customA' },
                },
                downloadFile: {
                  mutator: { path: './m/b.ts', name: 'customA' },
                },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const httpClient = await fs.promises.readFile(
        path.join(workspace, 'http-client.ts'),
        'utf8',
      );

      expect(httpClient).toContain(`import { customA } from './m/b';`);
      expect(httpClient).toContain(
        `import { customA as customA2 } from './m/a';`,
      );
      expect(httpClient).toMatch(/return customA[<(]/);
      expect(httpClient).toMatch(/return customA2[<(]/);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('avoids colliding mutator aliases with generated operation names (#5154)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(
        path.join(workspace, 'm/a.ts'),
        `export const customA = (url: string) => 'a:' + url;`,
      );
      await outputFile(
        path.join(workspace, 'm/b.ts'),
        `export const customA = (url: string) => 'b:' + url;`,
      );
      const opNameSpec: OpenApiDocument = {
        ...spec,
        paths: {
          ...spec.paths,
          '/custom-a2': get('customA2', download, ['special']),
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: opNameSpec },
          output: {
            target: './endpoints.ts',
            client: 'axios-functions',
            override: {
              operations: {
                downloadFile: {
                  mutator: { path: './m/a.ts', name: 'customA' },
                },
                taggedFile: {
                  mutator: { path: './m/b.ts', name: 'customA' },
                },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const generated = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );

      expect(generated).toContain(`import { customA } from './m/a';`);
      expect(generated).toContain(
        `import { customA as customA3 } from './m/b';`,
      );
      expect(generated).toContain('export const customA2 =');
      expect(generated).toMatch(/return customA3[<(]/);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('aliases colliding react-query queryKey, queryOptions, and mutationOptions mutators (#5154)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(
        path.join(workspace, 'm/a.ts'),
        `export const customKey = (params: unknown) => [params];
         export const customOpts = <T>(opts: T) => opts;
         export const customMutOpts = <T>(opts: T) => opts;`,
      );
      await outputFile(
        path.join(workspace, 'm/b.ts'),
        `export const customKey = (params: unknown) => ['b', params];
         export const customOpts = <T>(opts: T) => opts;
         export const customMutOpts = <T>(opts: T) => opts;`,
      );
      const querySpec: OpenApiDocument = {
        openapi: '3.0.3',
        info: { title: 'Query Mutators', version: '1.0.0' },
        paths: {
          '/a': {
            get: {
              operationId: 'getA',
              responses: { '200': { description: 'ok' } },
            },
            post: {
              operationId: 'createA',
              responses: { '200': { description: 'ok' } },
            },
          },
          '/b': {
            get: {
              operationId: 'getB',
              responses: { '200': { description: 'ok' } },
            },
            post: {
              operationId: 'createB',
              responses: { '200': { description: 'ok' } },
            },
          },
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: querySpec },
          output: {
            target: './endpoints.ts',
            client: 'react-query',
            override: {
              operations: {
                getA: {
                  query: {
                    queryKey: { path: './m/a.ts', name: 'customKey' },
                    queryOptions: { path: './m/a.ts', name: 'customOpts' },
                  },
                },
                getB: {
                  query: {
                    queryKey: { path: './m/b.ts', name: 'customKey' },
                    queryOptions: { path: './m/b.ts', name: 'customOpts' },
                  },
                },
                createA: {
                  query: {
                    mutationOptions: {
                      path: './m/a.ts',
                      name: 'customMutOpts',
                    },
                  },
                },
                createB: {
                  query: {
                    mutationOptions: {
                      path: './m/b.ts',
                      name: 'customMutOpts',
                    },
                  },
                },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const generated = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );

      expect(generated).toContain(`import { customKey } from './m/a';`);
      expect(generated).toContain(
        `import { customKey as customKey2 } from './m/b';`,
      );
      expect(generated).toContain(`import { customOpts } from './m/a';`);
      expect(generated).toContain(
        `import { customOpts as customOpts2 } from './m/b';`,
      );
      expect(generated).toContain(`import { customMutOpts } from './m/a';`);
      expect(generated).toContain(
        `import { customMutOpts as customMutOpts2 } from './m/b';`,
      );
      expect(generated).toContain('customKey(');
      expect(generated).toContain('customKey2(');
      expect(generated).toContain('customOpts(');
      expect(generated).toContain('customOpts2(');
      expect(generated).toContain('customMutOpts(');
      expect(generated).toContain('customMutOpts2(');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('allocates distinct aliases across request mutators and query mutators (#5154)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(
        path.join(workspace, 'm/a.ts'),
        `export const customA = (url: string) => Promise.resolve(url);`,
      );
      await outputFile(
        path.join(workspace, 'm/b.ts'),
        `export const customA = (url: string) => Promise.resolve(url);`,
      );
      await outputFile(
        path.join(workspace, 'm/c.ts'),
        `export const customA = <T>(opts: T) => opts;`,
      );
      const querySpec: OpenApiDocument = {
        openapi: '3.0.3',
        info: { title: 'Cross-Pass Mutators', version: '1.0.0' },
        paths: {
          '/a': {
            get: {
              operationId: 'getA',
              responses: { '200': { description: 'ok' } },
            },
          },
          '/b': {
            get: {
              operationId: 'getB',
              responses: { '200': { description: 'ok' } },
            },
          },
          '/c': {
            get: {
              operationId: 'getC',
              responses: { '200': { description: 'ok' } },
            },
          },
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: querySpec },
          output: {
            target: './endpoints.ts',
            client: 'react-query',
            override: {
              operations: {
                getA: {
                  mutator: { path: './m/a.ts', name: 'customA' },
                },
                getB: {
                  mutator: { path: './m/b.ts', name: 'customA' },
                },
                getC: {
                  query: {
                    queryOptions: { path: './m/c.ts', name: 'customA' },
                  },
                },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const generated = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );

      expect(generated).toContain(`import { customA } from './m/a';`);
      expect(generated).toContain(
        `import { customA as customA2 } from './m/b';`,
      );
      expect(generated).toContain(
        `import { customA as customA3 } from './m/c';`,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('reserves repeated default-export source bindings before checking collisions (#5154)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(
        path.join(workspace, 'm/a.ts'),
        `export default (value: unknown, _http?: unknown) => value;`,
      );
      await outputFile(
        path.join(workspace, 'm/b.ts'),
        `export default (value: unknown) => value;`,
      );
      const defaultSpec: OpenApiDocument = {
        openapi: '3.0.3',
        info: { title: 'Default Source Collisions', version: '1.0.0' },
        paths: {
          '/a': {
            get: {
              operationId: 'foo',
              responses: { '200': { description: 'ok' } },
            },
          },
          '/b': {
            get: {
              operationId: 'bar',
              parameters: [
                {
                  name: 'q',
                  in: 'query',
                  schema: { type: 'string' },
                },
              ],
              responses: { '200': { description: 'ok' } },
            },
          },
          '/c': {
            get: {
              operationId: 'baz',
              parameters: [
                {
                  name: 'q',
                  in: 'query',
                  schema: { type: 'string' },
                },
              ],
              responses: { '200': { description: 'ok' } },
            },
          },
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: defaultSpec },
          output: {
            target: './endpoints.ts',
            client: 'angular',
            override: {
              operations: {
                foo: {
                  mutator: './m/a.ts',
                },
                bar: {
                  paramsFilter: './m/a.ts',
                },
                baz: {
                  paramsFilter: './m/b.ts',
                },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const generated = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );

      expect(generated).toContain(`import fooMutator from './m/a';`);
      expect(generated).toContain(`import paramsFilterMutator from './m/a';`);
      expect(generated).toContain(`import paramsFilterMutator2 from './m/b';`);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('emits a shared default helper once across paramsFilter and queryOptions (#5154)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(
        path.join(workspace, 'identity.ts'),
        `export default <T>(value: T): T => value;`,
      );
      const sharedSpec: OpenApiDocument = {
        openapi: '3.0.3',
        info: { title: 'Shared Default Helper', version: '1.0.0' },
        paths: {
          '/items': {
            get: {
              operationId: 'listItems',
              parameters: [
                {
                  name: 'q',
                  in: 'query',
                  schema: { type: 'string' },
                },
              ],
              responses: { '200': { description: 'ok' } },
            },
          },
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: sharedSpec },
          output: {
            target: './endpoints.ts',
            client: 'angular-query',
            httpClient: 'angular',
            override: {
              operations: {
                listItems: {
                  paramsFilter: './identity.ts',
                  query: {
                    queryOptions: './identity.ts',
                  },
                },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const generated = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );
      const matches = generated.match(
        /import paramsFilterMutator from '\.\/identity';/g,
      );

      expect(matches).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it.each(['axios', 'axios-functions', 'angular'] as const)(
    'uses the selected mutator for %s when the fetch runtime style is shared',
    async (client) => {
      const workspace = await createTempWorkspace();

      try {
        await outputFile(
          path.join(workspace, 'transport.ts'),
          'export const petTransport = (config: { url: string }, _http?: unknown) => Promise.resolve(config.url);',
        );
        const options = await normalizeOptions(
          {
            input: { target: PETSTORE_SPEC },
            output: {
              client,
              target: './endpoints.ts',
              override: {
                fetch: { runtimeImplementationStyle: 'shared' },
                mutatorForOperation: () => ({
                  path: './transport.ts',
                  name: 'petTransport',
                }),
              },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);

        const implementation = await fs.promises.readFile(
          path.join(workspace, 'endpoints.ts'),
          'utf8',
        );
        expect(implementation).toContain('petTransport<');
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('rejects per-operation mutators with the shared fetch runtime', async () => {
    const workspace = await createTempWorkspace();
    const selectMutator = vi.fn();
    try {
      const options = normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            client: 'fetch',
            target: './endpoints.ts',
            override: {
              fetch: { runtimeImplementationStyle: 'shared' },
              mutatorForOperation: selectMutator,
            },
          },
        },
        workspace,
      );

      await expect(options).rejects.toThrow(/mutatorForOperation.*inline/i);
      expect(selectMutator).not.toHaveBeenCalled();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('imports useCallback for a selected React Query hook mutator', async () => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(
        path.join(workspace, 'use-transport.ts'),
        'export const useTransport = () => (config: { url: string }) => Promise.resolve(config.url);',
      );
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            client: 'react-query',
            httpClient: 'axios',
            target: './endpoints.ts',
            override: {
              mutatorForOperation: () => ({
                path: './use-transport.ts',
                name: 'useTransport',
              }),
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const implementation = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );

      expect(implementation).toContain('return useCallback(');
      expect(implementation).toMatch(
        /import\s*\{\s*useCallback\s*\}\s*from\s*['"]react['"]/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - async inferred Fetch mutators', () => {
  it.each([
    { client: 'fetch', runtimeImplementationStyle: 'inline' },
    { client: 'fetch', runtimeImplementationStyle: 'shared' },
    { client: 'react-query', runtimeImplementationStyle: 'inline' },
    { client: 'swr', runtimeImplementationStyle: 'inline' },
  ] as const)(
    'applies the option to $client $runtimeImplementationStyle output',
    async ({ client, runtimeImplementationStyle }) => {
      const workspace = await createTempWorkspace();
      try {
        await outputFile(
          path.join(workspace, 'mutator.ts'),
          'export const customFetch = <T>(_url: string, _options: RequestInit): Promise<T> => Promise.resolve({} as T);',
        );
        const options = await normalizeOptions(
          {
            input: {
              target: {
                ...PETSTORE_SPEC,
                paths: {
                  ...PETSTORE_SPEC.paths,
                  '/status': {
                    get: {
                      operationId: 'getStatus',
                      responses: { '204': { description: 'OK' } },
                    },
                  },
                },
              },
            },
            output: {
              target: './endpoints.ts',
              client,
              httpClient: 'fetch',
              override: {
                mutator: {
                  path: './mutator.ts',
                  name: 'customFetch',
                  inferred: true,
                },
                fetch: {
                  asyncInferredMutator: true,
                  runtimeImplementationStyle,
                },
                operations: {
                  getStatus: { fetch: { asyncInferredMutator: false } },
                },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const implementation = await fs.promises.readFile(
          path.join(workspace, 'endpoints.ts'),
          'utf8',
        );
        expect(implementation).toContain('listPets = async (');
        expect(implementation).toContain('getStatus = (');
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('generateSpec - unchanged formatted output', () => {
  it('keeps mtimes when prettier produces the same final files', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');
    const schemasDir = path.join(workspace, 'model');

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            schemas: './model',
            client: 'zod',
            formatter: 'prettier',
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);
      const generatedFiles = [
        targetFile,
        ...(await fs.promises.readdir(schemasDir)).map((file) =>
          path.join(schemasDir, file),
        ),
      ];
      const past = new Date('2020-01-01T00:00:00.000Z');
      await Promise.all(
        generatedFiles.map((file) => fs.promises.utimes(file, past, past)),
      );

      await generateSpec(workspace, options);

      const mtimes = await Promise.all(
        generatedFiles.map(
          async (file) => (await fs.promises.stat(file)).mtimeMs,
        ),
      );
      expect(mtimes).toEqual(generatedFiles.map(() => past.getTime()));
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - collision-safe Axios URL helpers', () => {
  for (const client of ['axios-functions', 'axios', 'react-query'] as const) {
    it(`keeps ${client} output free of duplicate declarations`, async () => {
      const workspace = await createTempWorkspace();
      const targetFile = path.join(workspace, 'endpoints.ts');

      try {
        const options = await normalizeOptions(
          {
            input: { target: URL_HELPER_COLLISION_SPEC },
            output: {
              target: './endpoints.ts',
              client,
              ...(client === 'react-query' ? { httpClient: 'axios' } : {}),
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);

        const content = await fs.promises.readFile(targetFile, 'utf8');
        expect(content).toContain('getFooUrl2');
        expect(content).toContain('getGetFooUrlUrl');
        expect(content.match(/(?:export )?const getFooUrl\s*=/g)).toHaveLength(
          1,
        );
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    });
  }
});

describe('generateSpec - repeated path parameters', () => {
  it('generates one argument and substitutes it at every occurrence', async () => {
    const workspace = await createTempWorkspace();
    try {
      const spec: OpenApiDocument = {
        openapi: '3.1.0',
        info: { title: 'Project audit', version: '1.0.0' },
        paths: {
          '/tenants/{tenantId}/projects/{projectId}/audit/{tenantId}': {
            get: {
              operationId: 'getProjectAudit',
              parameters: ['tenantId', 'projectId'].map((name) => ({
                name,
                in: 'path',
                required: true,
                schema: { type: 'string' },
              })),
              responses: { '204': { description: 'No content' } },
            },
          },
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: { target: './endpoints.ts', client: 'fetch' },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const { getGetProjectAuditUrl } = await dynamicImport<{
        getGetProjectAuditUrl: (tenantId: string, projectId: string) => string;
      }>('./endpoints.ts', workspace, false);
      expect(getGetProjectAuditUrl('acme', 'api')).toBe(
        '/tenants/acme/projects/api/audit/acme',
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - HTTP QUERY method', () => {
  it('generates clients for QUERY operations with request bodies', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: QUERY_METHOD_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'fetch',
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');

      expect(content).toContain('export const searchPets =');
      expect(content).toContain("method: 'QUERY'");
      expect(content).toContain('body: JSON.stringify(searchPetsBody)');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - schemas: false', () => {
  it('does not generate separate schema files when schemas is false', async () => {
    const workspace = await createTempWorkspace();
    const schemasDir = path.join(workspace, 'model');
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'zod',
            schemas: false,
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      // schemas: false should prevent the schemas directory from being created
      expect(fs.existsSync(schemasDir)).toBe(false);

      // The target file should still be generated
      expect(fs.existsSync(targetFile)).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('generates separate schema files when schemas is a path', async () => {
    const workspace = await createTempWorkspace();
    const schemasDir = path.join(workspace, 'model');
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'zod',
            schemas: './model',
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      // schemas: './model' should create the schemas directory with files
      expect(fs.existsSync(schemasDir)).toBe(true);
      const schemaFiles = await fs.promises.readdir(schemasDir);
      expect(schemaFiles.length).toBeGreaterThan(0);

      // The target file should also be generated
      expect(fs.existsSync(targetFile)).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it.each([true, false])(
    'routes TypeScript schemas and client imports with indexFiles=%s',
    async (indexFiles) => {
      const workspace = await createTempWorkspace();
      const schemasDir = path.join(workspace, 'schemas');

      try {
        const options = await normalizeOptions(
          {
            input: { target: ROUTED_SCHEMA_SPEC },
            output: {
              target: './endpoints.ts',
              client: 'fetch',
              indexFiles,
              schemas: {
                path: './schemas',
                type: 'typescript',
                routes: { default: 'models', enum: 'types' },
              },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);

        expect(fs.existsSync(path.join(schemasDir, 'models/pet.ts'))).toBe(
          true,
        );
        expect(fs.existsSync(path.join(schemasDir, 'types/petStatus.ts'))).toBe(
          true,
        );
        expect(
          await fs.promises.readFile(
            path.join(schemasDir, 'models/pet.ts'),
            'utf8',
          ),
        ).toContain("from '../types/petStatus'");

        const client = await fs.promises.readFile(
          path.join(workspace, 'endpoints.ts'),
          'utf8',
        );
        expect(client).toContain(
          indexFiles ? "from './schemas'" : "from './schemas/models/pet'",
        );
        if (indexFiles) {
          expect(
            await fs.promises.readFile(
              path.join(schemasDir, 'index.ts'),
              'utf8',
            ),
          ).toContain("export * from './models';");
          expect(
            await fs.promises.readFile(
              path.join(schemasDir, 'models/index.ts'),
              'utf8',
            ),
          ).toContain("export * from './pet';");
        }
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('routes a large mixed schema graph without losing cross-route references', async () => {
    const workspace = await createTempWorkspace();
    const schemasDir = path.join(workspace, 'schemas');

    try {
      const options = await normalizeOptions(
        {
          input: { target: LARGE_ROUTED_SCHEMA_SPEC },
          output: {
            target: './large-endpoints.ts',
            client: 'fetch',
            indexFiles: false,
            schemas: {
              path: './schemas',
              type: 'typescript',
              routes: { default: 'models', enum: 'types' },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const modelFiles = await fs.promises.readdir(
        path.join(schemasDir, 'models'),
      );
      const enumFiles = await fs.promises.readdir(
        path.join(schemasDir, 'types'),
      );
      expect(modelFiles).toEqual(
        expect.arrayContaining([
          'account.ts',
          'address.ts',
          'order.ts',
          'product.ts',
        ]),
      );
      expect(enumFiles).toEqual(
        expect.arrayContaining([
          'accountStatus.ts',
          'countryCode.ts',
          'orderStatus.ts',
          'paymentCurrency.ts',
        ]),
      );

      const generatedModels = await Promise.all(
        modelFiles
          .filter((file) => file.endsWith('.ts'))
          .map((file) =>
            fs.promises.readFile(path.join(schemasDir, 'models', file), 'utf8'),
          ),
      );
      expect(generatedModels.join('\n')).not.toContain('__REF_');
      expect(generatedModels.join('\n')).toMatch(/from ['"]\.\.\/types\//);
      expect(
        await fs.promises.readFile(
          path.join(workspace, 'large-endpoints.ts'),
          'utf8',
        ),
      ).toContain("from './schemas/models/order'");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('routes reusable Zod schemas and enums into separate directories', async () => {
    const workspace = await createTempWorkspace();
    const schemasDir = path.join(workspace, 'schemas');

    try {
      const options = await normalizeOptions(
        {
          input: { target: ROUTED_SCHEMA_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'fetch',
            indexFiles: true,
            schemas: {
              path: './schemas',
              type: 'zod',
              routes: { default: 'models', enum: 'types' },
            },
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      expect(fs.existsSync(path.join(schemasDir, 'models/pet.zod.ts'))).toBe(
        true,
      );
      expect(
        fs.existsSync(path.join(schemasDir, 'types/petStatus.zod.ts')),
      ).toBe(true);
      expect(
        await fs.promises.readFile(
          path.join(schemasDir, 'models/pet.zod.ts'),
          'utf8',
        ),
      ).toContain("from '../types/petStatus.zod'");
      expect(
        await fs.promises.readFile(
          path.join(schemasDir, 'models/index.ts'),
          'utf8',
        ),
      ).toContain("export * from './pet.zod'");
      expect(
        await fs.promises.readFile(
          path.join(schemasDir, 'types/index.ts'),
          'utf8',
        ),
      ).toContain("export * from './petStatus.zod'");
      expect(
        await fs.promises.readFile(path.join(schemasDir, 'index.ts'), 'utf8'),
      ).toContain("export * from './models/index'");
      expect(
        await fs.promises.readFile(path.join(schemasDir, 'index.ts'), 'utf8'),
      ).toContain("export * from './types/index'");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('routes Zod client imports directly when indexFiles is disabled', async () => {
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: ROUTED_SCHEMA_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'fetch',
            indexFiles: false,
            schemas: {
              path: './schemas',
              type: 'zod',
              routes: { default: 'models', enum: 'types' },
            },
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const endpoints = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );
      expect(endpoints).toContain("from './schemas/models/pet.zod'");
      expect(endpoints).not.toContain("from './schemas/pet.zod'");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - schemas without target', () => {
  it.each(['zod', 'axios'] as const)(
    'writes only schema files when %s output has no target',
    async (client) => {
      const workspace = await createTempWorkspace();
      const schemasDir = path.join(workspace, 'model');

      try {
        const options = await normalizeOptions(
          {
            input: { target: PETSTORE_SPEC },
            output: {
              client,
              schemas:
                client === 'zod' ? { path: './model', type: 'zod' } : './model',
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);

        expect((await readdir(workspace)).toSorted()).toEqual(['model']);
        const schemaFiles = await readdir(schemasDir);
        expect(schemaFiles).toContain(
          client === 'zod' ? 'pet.zod.ts' : 'pet.ts',
        );
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  const TAGGED_OPERATIONS_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Tagged operations', version: '1.0.0' },
    paths: {
      '/pets': {
        post: {
          operationId: 'createPet',
          tags: ['pets'],
          parameters: [
            { name: 'dryRun', in: 'query', schema: { type: 'boolean' } },
          ],
          requestBody: {
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/NewPet' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Created',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Pet' },
                },
              },
            },
          },
        },
      },
      '/stores': {
        get: {
          operationId: 'listStores',
          tags: ['stores'],
          responses: {
            '200': {
              description: 'Stores',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Store' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        NewPet: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
        Pet: {
          type: 'object',
          required: ['id', 'name'],
          properties: { id: { type: 'integer' }, name: { type: 'string' } },
        },
        Store: {
          type: 'object',
          properties: {
            pets: {
              type: 'array',
              items: { $ref: '#/components/schemas/Pet' },
            },
          },
        },
      },
    },
  };

  const readTree = async (dir: string): Promise<Record<string, string>> => {
    const entries = await readdir(dir, {
      recursive: true,
      withFileTypes: true,
    });
    return Object.fromEntries(
      await Promise.all(
        entries
          .filter((entry) => entry.isFile())
          .map(async (entry) => {
            const file = path.join(entry.parentPath, entry.name);
            return [
              path.relative(dir, file).replaceAll('\\', '/'),
              await fs.promises.readFile(file, 'utf8'),
            ] as const;
          }),
      ),
    );
  };

  const generateModel = async (output: OutputOptions) => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        { input: { target: TAGGED_OPERATIONS_SPEC }, output },
        workspace,
      );
      await generateSpec(workspace, options);
      return {
        rootEntries: (await readdir(workspace)).toSorted(),
        model: await readTree(path.join(workspace, 'model')),
      };
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  };

  it.each<[string, OutputOptions]>([
    [
      'zod operation schemas',
      { client: 'zod', schemas: { path: './model', type: 'zod' } },
    ],
    [
      'typescript schemas split by tags',
      {
        mode: 'tags-split',
        schemas: { path: './model', type: 'typescript', splitByTags: true },
      },
    ],
  ])('writes the same %s as an output with a target', async (_, output) => {
    const withTarget = await generateModel({
      ...output,
      target: './endpoints.ts',
    });
    const withoutTarget = await generateModel(output);

    expect(withoutTarget.rootEntries).toEqual(['model']);
    expect(Object.keys(withoutTarget.model).length).toBeGreaterThan(0);
    expect(withoutTarget.model).toEqual(withTarget.model);
  });

  it('writes the manifest in the schemas directory when there is no target', async () => {
    const { rootEntries, model } = await generateModel({
      schemas: './model/api.v1',
      operationManifest: true,
    });

    expect(rootEntries).toEqual(['model']);
    const manifest = model['api.v1/taggedOperations.operations.ts'];
    expect(manifest).toContain("from './index'");
    expect(manifest).toContain('"operationName": "createPet"');
    expect(manifest).toContain('query: CreatePetParams;');
    expect(manifest).toContain('body: NewPet;');
    expect(manifest).toContain('response: Store;');
  });

  it('names the manifest after a single schemas file without its extension', async () => {
    const { model } = await generateModel({
      schemas: { path: './model/pets.types.mts', mode: 'single' },
      operationManifest: true,
      tsconfig: { compilerOptions: { module: 'NodeNext' } },
    });

    expect(model['pets.types.operations.ts']).toContain(
      "from './pets.types.mjs'",
    );
  });

  it('assigns zod schemas to the tags whose operations use them', async () => {
    const { model } = await generateModel({
      client: 'zod',
      mode: 'tags-split',
      schemas: { path: './model', type: 'zod', splitByTags: true },
    });

    expect(Object.keys(model)).toEqual(
      expect.arrayContaining([
        'pet.zod.ts',
        'pets/newPet.zod.ts',
        'pets/createPetBody.zod.ts',
        'stores/store.zod.ts',
      ]),
    );
  });

  it('writes the workspace index for a split-mode output with no target', async () => {
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: TAGGED_OPERATIONS_SPEC },
          output: {
            workspace: './api',
            mode: 'split',
            schemas: './model',
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const index = await fs.promises.readFile(
        path.join(workspace, 'api', 'index.ts'),
        'utf8',
      );
      expect(index).toContain('./model');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - generateReusableSchemas inline (single mode)', () => {
  // Regression for #3463 follow-up: with `client: 'zod'` +
  // `generateReusableSchemas` + operations + no `schemas:` dir, operations
  // reference component schemas by name, so the component definitions must be
  // emitted inline in the same single file (previously they were skipped
  // because operations were present, leaving dangling references).
  it('emits referenced component schemas inline alongside operations', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'zod.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './zod.ts',
            mode: 'single',
            client: 'zod',
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');

      // The component schema referenced by the operation is defined inline
      // (PascalCase identifier, consistent with operation wrappers)...
      expect(content).toContain('export const Pet = zod.object(');
      // ...and an operation schema references it by name.
      expect(content).toMatch(/\bPet\b/);
      // The inline definition must come before the operation exports that use
      // it (anchor on the operation name section, derived from operationId).
      expect(content.indexOf('export const Pet =')).toBeLessThan(
        content.indexOf('export const ListPets'),
      );
      // Exactly one zod import — the inline schemas must not redeclare `zod`
      // on top of the zod client's `import * as zod from 'zod'`.
      expect(content.match(/from 'zod'/g) ?? []).toHaveLength(1);
      // No unresolved sentinels.
      expect(content).not.toContain('__REF_');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('writes the schema module to a file-like schemas.path in single mode', async () => {
    const workspace = await createTempWorkspace();
    const schemasFile = path.join(workspace, 'schemas.zod.ts');
    const mutatorFile = path.join(workspace, 'zod-params.ts');

    try {
      await fs.promises.writeFile(
        mutatorFile,
        'export const zodParams = (_ctx: unknown) => ({});\n',
      );

      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './client.ts',
            mode: 'single',
            client: 'zod',
            schemas: {
              path: './schemas.zod.ts',
              type: 'zod',
              mode: 'single',
            },
            override: {
              zod: {
                generateReusableSchemas: true,
                params: { path: './zod-params.ts', name: 'zodParams' },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      // The named file is the schema module; no <dir>/index.zod.ts is created.
      const content = await fs.promises.readFile(schemasFile, 'utf8');
      expect(content).toContain('export const Pet = zod.object(');
      expect(fs.existsSync(path.join(workspace, 'index.zod.ts'))).toBe(false);

      // The zodParams mutator is emitted beside the schema file and imported
      // with the relative path a sibling module needs.
      expect(fs.existsSync(path.join(workspace, 'zod-params.ts'))).toBe(true);
      expect(content).toMatch(
        /import \{ zodParams \} from ['"]\.\/zod-params['"]/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - generateReusableSchemas inline + override.zod.params', () => {
  // Regression: with `client: 'zod'` + `generateReusableSchemas: true` and no
  // `output.schemas` dir, the inline-reusable writer emits component schemas
  // into the operation file (single mode) or an adjacent `.schemas` file
  // (split/tags). `override.zod.params` must be threaded through that path so
  // the named `export const Pet = …` definitions get `zodParams(…)` injection
  // — previously only the operation wrappers in `generateZodRoute` did,
  // leaving the shared definitions uninjected.
  it('injects zodParams on inline component schemas in single mode', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'zod.ts');
    const mutatorFile = path.join(workspace, 'zod-params.ts');

    try {
      await fs.promises.writeFile(
        mutatorFile,
        'export const zodParams = (_ctx: unknown) => ({});\n',
      );

      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './zod.ts',
            mode: 'single',
            client: 'zod',
            override: {
              zod: {
                generateReusableSchemas: true,
                params: { path: './zod-params.ts', name: 'zodParams' },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');

      // Inline component schema is injected with location: 'schema' and the
      // component's name (not an operation's) — that's the whole point of
      // wiring this through the reusable path.
      expect(content).toContain('export const Pet = zod.object(');
      expect(content).toMatch(
        /zodParams\(\{"operationId":"","location":"schema","schemaName":"Pet","fieldPath":\["name"\],"validator":"string"\}\)/,
      );
      // Exactly one zodParams import in single mode: the operation file
      // builder already emits one via each verb's mutators array, and the
      // inline schemas live in the same file — emitting a second `import
      // { zodParams }` line would be a duplicate.
      expect(
        content.match(/import \{ zodParams \} from ['"]\.\/zod-params['"]/g) ??
          [],
      ).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // Split mode writes the inline schemas to a separate `<name>.schemas.ts`
  // file with no other imports, so the params-mutator import has to be
  // emitted from the inline writer itself — the outer operation file builder
  // can't reach across files.
  it('emits the zodParams import in the split-mode schemas file', async () => {
    const workspace = await createTempWorkspace();
    const schemasFile = path.join(workspace, 'zod.schemas.ts');
    const targetFile = path.join(workspace, 'zod.ts');
    const mutatorFile = path.join(workspace, 'zod-params.ts');

    try {
      await fs.promises.writeFile(
        mutatorFile,
        'export const zodParams = (_ctx: unknown) => ({});\n',
      );

      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './zod.ts',
            mode: 'split',
            client: 'zod',
            override: {
              zod: {
                generateReusableSchemas: true,
                params: { path: './zod-params.ts', name: 'zodParams' },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const schemasContent = await fs.promises.readFile(schemasFile, 'utf8');
      const targetContent = await fs.promises.readFile(targetFile, 'utf8');

      // Injection lands in the schemas file...
      expect(schemasContent).toContain('export const Pet = zod.object(');
      expect(schemasContent).toMatch(
        /zodParams\(\{"operationId":"","location":"schema","schemaName":"Pet","fieldPath":\["name"\],"validator":"string"\}\)/,
      );
      // ...with its own import (the operation file's import doesn't reach
      // here — different file).
      expect(schemasContent).toMatch(
        /import \{ zodParams \} from ['"]\.\/zod-params['"]/,
      );
      // The operation file still imports zodParams independently (used by
      // operation wrappers via `generateZodRoute`'s mutators array).
      expect(targetContent).toMatch(
        /import \{ zodParams \} from ['"]\.\/zod-params['"]/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // `tags` mode looks like `single` but isn't: per-tag operation files live
  // alongside a separate `<name>.schemas.ts` file. The schemas file has no
  // other imports either, so — same as `split` — it has to emit the params
  // import from inside the inline writer. Pinning this so the case can't
  // silently regress to "no import → `zodParams` undefined at runtime".
  const TAGGED_SPEC: OpenApiDocument = {
    ...PETSTORE_SPEC,
    paths: {
      '/pets': {
        get: {
          ...PETSTORE_SPEC.paths?.['/pets']?.get,
          tags: ['pets'],
        },
      },
    },
  };

  it('emits the zodParams import in the tags-mode schemas file', async () => {
    const workspace = await createTempWorkspace();
    const schemasFile = path.join(workspace, 'zod.schemas.ts');
    const mutatorFile = path.join(workspace, 'zod-params.ts');

    try {
      await fs.promises.writeFile(
        mutatorFile,
        'export const zodParams = (_ctx: unknown) => ({});\n',
      );

      const options = await normalizeOptions(
        {
          input: { target: TAGGED_SPEC },
          output: {
            target: './zod.ts',
            mode: 'tags',
            client: 'zod',
            override: {
              zod: {
                generateReusableSchemas: true,
                params: { path: './zod-params.ts', name: 'zodParams' },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const schemasContent = await fs.promises.readFile(schemasFile, 'utf8');

      expect(schemasContent).toContain('export const Pet = zod.object(');
      expect(schemasContent).toMatch(
        /zodParams\(\{"operationId":"","location":"schema","schemaName":"Pet","fieldPath":\["name"\],"validator":"string"\}\)/,
      );
      expect(schemasContent).toMatch(
        /import \{ zodParams \} from ['"]\.\/zod-params['"]/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('emits the zodParams import in the tags-split schemas file', async () => {
    const workspace = await createTempWorkspace();
    // In tags-split, operation files nest under `<dirname>/<tag>/<tag>.ts`
    // but the inline schemas file stays at the root next to `zod-params.ts`.
    const schemasFile = path.join(workspace, 'zod.schemas.ts');
    const mutatorFile = path.join(workspace, 'zod-params.ts');

    try {
      await fs.promises.writeFile(
        mutatorFile,
        'export const zodParams = (_ctx: unknown) => ({});\n',
      );

      const options = await normalizeOptions(
        {
          input: { target: TAGGED_SPEC },
          output: {
            target: './zod.ts',
            mode: 'tags-split',
            client: 'zod',
            override: {
              zod: {
                generateReusableSchemas: true,
                params: { path: './zod-params.ts', name: 'zodParams' },
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const schemasContent = await fs.promises.readFile(schemasFile, 'utf8');

      expect(schemasContent).toContain('export const Pet = zod.object(');
      expect(schemasContent).toMatch(
        /zodParams\(\{"operationId":"","location":"schema","schemaName":"Pet","fieldPath":\["name"\],"validator":"string"\}\)/,
      );
      expect(schemasContent).toMatch(
        /import \{ zodParams \} from ['"]\.\/zod-params['"]/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - generateReusableSchemas recursive ($ref to self)', () => {
  // Regression: a self-referential component schema is emitted as a single
  // reusable `const` whose initializer references itself through `zod.lazy`.
  // TypeScript rejects such a `const` under strict / noImplicitAny with TS7022
  // ("'X' implicitly has type 'any' ... referenced directly or indirectly in
  // its own initializer"). The writer fixes this by generating the recursive
  // TS type and pinning the schema to it: `const X: zod.ZodType<X>`. That both
  // satisfies the compiler and preserves full `z.infer` typing through the
  // recursion (rather than collapsing recursive positions to `unknown`).
  const RECURSIVE_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Recursive', version: '1.0.0' },
    paths: {
      '/values': {
        get: {
          operationId: 'listValues',
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/JsonValue' },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        JsonValue: {
          anyOf: [
            {
              anyOf: [
                { type: 'string' },
                { type: 'number' },
                { type: 'boolean' },
              ],
            },
            {
              type: 'array',
              items: { $ref: '#/components/schemas/JsonValue' },
            },
            {
              type: 'object',
              additionalProperties: { $ref: '#/components/schemas/JsonValue' },
            },
          ],
        },
      },
    },
  };

  it('pins the recursive schema to a generated TS type so it type-checks with full inference', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'zod.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: RECURSIVE_SPEC },
          output: {
            target: './zod.ts',
            mode: 'single',
            client: 'zod',
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');

      // A recursive TS type is generated for the schema. Asserted with a
      // whitespace-tolerant regex (union-bar spacing and index-signature brace
      // spacing are formatter-dependent) that still pins the structure: the
      // union of the four primitives plus the self-referential array and the
      // index signature whose value type is `JsonValue`.
      expect(content).toMatch(
        /export type JsonValue\s*=\s*string\s*\|\s*number\s*\|\s*boolean\s*\|\s*JsonValue\[\]\s*\|\s*\{\s*\[key:\s*string\]:\s*JsonValue\s*\}/,
      );
      // ...and the schema const is pinned to it (the fix for TS7022).
      expect(content).toContain(
        'export const JsonValue: zod.ZodType<JsonValue, JsonValueInput> = zod.union(',
      );
      // The self-reference is a plain lazy (the const annotation breaks the
      // self-inference cycle, so no callback annotation is needed).
      expect(content).toContain('zod.lazy(() => JsonValue)');
      // The recursive schema must NOT re-derive its type from itself via
      // `zod.input<typeof JsonValue>` — that alias would be circular.
      expect(content).not.toContain(
        'export type JsonValue = zod.input<typeof JsonValue>',
      );
      // No unresolved sentinels.
      expect(content).not.toContain('__REF_');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // The split-mode writer merges `extraImports` (TS-body refs the zod runtime
  // collapses, e.g. a `propertyNames` $ref) into per-file imports. Inline
  // single-file mode resolves everything in the same file and discards
  // `extraImports`; a regression that started threading those names into the
  // inline output as bogus `from './X'` lines wouldn't be caught by the
  // split-mode test alone.
  const RECURSIVE_PROPERTY_NAMES_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'RecursivePropertyNames', version: '1.0.0' },
    paths: {
      '/trees': {
        get: {
          operationId: 'listTrees',
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/Tree' },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Tree: {
          type: 'object',
          properties: {
            children: {
              type: 'object',
              propertyNames: { $ref: '#/components/schemas/RelationType' },
              additionalProperties: {
                type: 'array',
                items: { $ref: '#/components/schemas/Tree' },
              },
            },
          },
        },
        RelationType: {
          type: 'string',
          enum: ['parent', 'child', 'sibling'],
        },
      },
    },
  };

  it('emits no sibling imports in single mode even when the recursive TS body references another component', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'zod.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: RECURSIVE_PROPERTY_NAMES_SPEC },
          output: {
            target: './zod.ts',
            mode: 'single',
            client: 'zod',
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');

      // Both component schemas are emitted inline...
      expect(content).toContain(
        'export const Tree: zod.ZodType<Tree, TreeInput> = zod.object(',
      );
      expect(content).toContain('export const RelationType = zod.enum(');
      // ...and the recursive type references the inline RelationType through
      // the `Record<>` key.
      expect(content).toMatch(/Record<\s*RelationType/);
      // No sibling imports leaked through `extraImports`: every component
      // (including `RelationType`) lives in this same file.
      expect(content).not.toMatch(/from '\.\/RelationType'/);
      expect(content).not.toMatch(/from '\.\/Tree'/);
      expect(content).not.toContain('__REF_');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - generateReusableSchemas inline (pure-$ref operations)', () => {
  // Regression: the zod client's `import * as zod from 'zod'` is usage-gated on
  // the operations implementation. When every operation is a pure-`$ref` alias
  // (`export const GetThingResponse = Thing`), the client emits NO zod import,
  // so the inline schema block (which always uses zod) must supply it — else the
  // generated file references `zod` with no import and fails to compile.
  const PURE_REF_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'PureRef', version: '1.0.0' },
    paths: {
      '/thing': {
        get: {
          operationId: 'getThing',
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Thing' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Thing: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
      },
    },
  };

  it('emits the zod import when no operation references zod directly', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'zod.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: PURE_REF_SPEC },
          output: {
            target: './zod.ts',
            mode: 'single',
            client: 'zod',
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');

      // The component schema is defined inline...
      expect(content).toContain('export const Thing = zod.object(');
      // ...the operation wrapper is a pure-$ref alias (no `zod.` usage)...
      expect(content).toContain('export const GetThingResponse = Thing');
      // ...and exactly one zod import is present (the bug emitted zero).
      // Match either quote style so the assertion survives generator quote
      // changes while still asserting a single `zod` module import.
      expect(content.match(/from ['"]zod['"]/g) ?? []).toHaveLength(1);
      expect(content).not.toContain('__REF_');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - generateReusableSchemas wrapper/import name collision (#3478)', () => {
  // component schema name, the operation wrapper used to be emitted with the
  // same identifier as the import:
  //
  //   import { ListPetsResponse } from "./schemas";
  //   export const ListPetsResponseItem = ListPetsResponse;     // TDZ self-ref
  //   export const ListPetsResponse = zod.array(...);            // shadows import
  //
  // TypeScript rejects this with TS7022. The fix appends a `Schema` suffix to
  // the wrapper (and its `Item` companion) when the chosen name would collide
  // with an imported ref, leaving the import's meaning intact.
  const COLLISION_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Collision', version: '1.0.0' },
    paths: {
      '/pets': {
        get: {
          operationId: 'listPets',
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/ListPetsResponse' },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        ListPetsResponse: {
          type: 'object',
          required: ['id', 'name'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
          },
        },
      },
    },
  };

  it('renames the operation wrapper to avoid shadowing the imported component schema', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'zod.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: COLLISION_SPEC },
          output: {
            target: './zod.ts',
            mode: 'single',
            client: 'zod',
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');

      // The component schema retains its name.
      expect(content).toContain('export const ListPetsResponse = zod.object(');
      // The operation wrapper is renamed with a `Schema` suffix so the array
      // initializer references the imported (`ListPetsResponse`) component
      // instead of itself.
      expect(content).toContain(
        'export const ListPetsResponseSchemaItem = ListPetsResponse',
      );
      expect(content).toContain(
        'export const ListPetsResponseSchema = zod.array(ListPetsResponseSchemaItem)',
      );
      // Crucially, the pre-fix bug pattern (the operation wrapper redeclaring
      // the imported name) must NOT appear.
      expect(content).not.toMatch(
        /export const ListPetsResponse = zod\.array\(/,
      );
      expect(content).not.toContain('__REF_');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // When the base name AND its `Schema`-suffixed companion both already exist
  // as imported components, the allocator's counter branch (`Schema1`) must
  // fire. The above test only exercises the single-suffix path; nothing here
  // would catch a regression that broke the `while (collides(candidate))`
  // loop.
  const DOUBLE_COLLISION_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'DoubleCollision', version: '1.0.0' },
    paths: {
      '/pets': {
        get: {
          operationId: 'listPets',
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['first', 'second'],
                    properties: {
                      first: { $ref: '#/components/schemas/ListPetsResponse' },
                      second: {
                        $ref: '#/components/schemas/ListPetsResponseSchema',
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        ListPetsResponse: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        ListPetsResponseSchema: {
          type: 'object',
          required: ['name'],
          properties: { name: { type: 'string' } },
        },
      },
    },
  };

  it('falls through to the numeric-counter suffix when both base and `Schema` collide', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'zod.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: DOUBLE_COLLISION_SPEC },
          output: {
            target: './zod.ts',
            mode: 'single',
            client: 'zod',
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');

      // Both component schemas keep their names.
      expect(content).toContain('export const ListPetsResponse = zod.object(');
      expect(content).toContain(
        'export const ListPetsResponseSchema = zod.object(',
      );
      // The operation wrapper picks `Schema1` because `Schema` is already
      // taken by a component import.
      expect(content).toMatch(
        /export const ListPetsResponseSchema1 = zod\.object\(/,
      );
      // Neither component declaration is shadowed by an operation wrapper.
      expect(
        content.match(/export const ListPetsResponse = /g) ?? [],
      ).toHaveLength(1);
      expect(
        content.match(/export const ListPetsResponseSchema = /g) ?? [],
      ).toHaveLength(1);
      expect(content).not.toContain('__REF_');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - useNamedParameters + zod schema output', () => {
  // The fetch client references a named `${Op}PathParameters` type in its
  // signatures. In zod schema mode that type must be emitted as a zod schema
  // (with a companion `zod.input` type) instead of being dropped — otherwise
  // the import resolves to nothing and the output fails to compile.
  const PATH_PARAM_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Petstore', version: '1.0.0' },
    paths: {
      '/pets/{petId}': {
        get: {
          operationId: 'showPetById',
          parameters: [
            {
              name: 'petId',
              in: 'path',
              required: true,
              schema: { type: 'string' },
            },
          ],
          responses: { '200': { description: 'A pet' } },
        },
      },
    },
  };

  it('emits a `${Op}PathParameters` zod schema with companion input type', async () => {
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: PATH_PARAM_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'fetch',
            schemas: { path: './model', type: 'zod' },
            override: { useNamedParameters: true },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const schema = await fs.promises.readFile(
        path.join(workspace, 'model', 'showPetByIdPathParameters.zod.ts'),
        'utf8',
      );
      // Emitted as a zod object plus a companion `zod.input` type the client
      // can reference as a type (rather than being dropped).
      expect(schema).toContain(
        'export const ShowPetByIdPathParameters = zod.object(',
      );
      expect(schema).toContain(
        'export type ShowPetByIdPathParameters = zod.input<typeof ShowPetByIdPathParameters>;',
      );

      // The endpoints file consumes the named type in its signature.
      const endpoints = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );
      expect(endpoints).toMatch(/:\s*ShowPetByIdPathParameters/);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - schemas.importPath', () => {
  it('uses package import specifier in generated endpoint imports (single mode)', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            mode: 'single',
            schemas: {
              path: './model',
              type: 'typescript',
              importPath: '@acme/models',
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');
      expect(content).toMatch(/from\s+'@acme\/models'/);
      expect(content).not.toMatch(/from\s+'\.\./);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('uses package import specifier in generated endpoint imports (tags mode)', async () => {
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            mode: 'tags',
            schemas: {
              path: './model',
              type: 'typescript',
              importPath: '@acme/models',
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const files = await fs.promises.readdir(workspace);
      const tagFileName = files.find(
        (f) => f.endsWith('.ts') && f !== 'endpoints.ts',
      );
      expect(tagFileName).toBeTruthy();
      const content = await fs.promises.readFile(
        path.join(workspace, tagFileName ?? ''),
        'utf8',
      );
      expect(content).toMatch(/from\s+'@acme\/models'/);
      expect(content).not.toMatch(/from\s+'\.\./);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('uses package import specifier in generated endpoint imports (tags-split mode)', async () => {
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            schemas: {
              path: './model',
              type: 'typescript',
              importPath: '@acme/models',
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      // Sorted so the tag file comes before the root barrel, whatever readdir's order.
      const entries = (
        await fs.promises.readdir(workspace, { recursive: true })
      ).toSorted();
      const tsFile = entries.find(
        (e) => String(e).endsWith('.ts') && !String(e).includes('model'),
      );
      expect(tsFile).toBeTruthy();
      const tagFile = path.join(workspace, String(tsFile));
      const content = await fs.promises.readFile(tagFile, 'utf8');
      expect(content).toMatch(/from\s+'@acme\/models'/);
      expect(content).not.toMatch(/from\s+'\.\./);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('uses package import specifier in generated endpoint imports (split mode)', async () => {
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            mode: 'split',
            schemas: {
              path: './model',
              type: 'typescript',
              importPath: '@acme/models',
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );
      expect(content).toMatch(/from\s+'@acme\/models'/);
      expect(content).not.toMatch(/from\s+'\.\./);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('uses package import specifier with indexFiles (single mode)', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            mode: 'single',
            indexFiles: true,
            schemas: {
              path: './model',
              type: 'typescript',
              importPath: '@acme/models',
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf8');
      expect(content).toMatch(/from\s+'@acme\/models'/);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - schemas.splitByTags validation', () => {
  const SPEC_WITH_TAGS: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Tagged', version: '1.0.0' },
    paths: {
      '/pets': {
        get: {
          operationId: 'listPets',
          tags: ['pets'],
          responses: {
            '200': {
              description: 'List',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Pet' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Pet: {
          type: 'object',
          properties: { id: { type: 'integer' }, name: { type: 'string' } },
          required: ['id', 'name'],
        },
      },
    },
  };

  const SPEC_WITH_TAGS_AND_SHARED_SCHEMAS: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Tagged shared schemas', version: '1.0.0' },
    paths: {
      '/pets': {
        get: {
          operationId: 'listPets',
          tags: ['pets'],
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer' },
            },
          ],
          responses: {
            '200': {
              description: 'List pets',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Pet' },
                },
              },
            },
          },
        },
      },
      '/stores': {
        get: {
          operationId: 'listStores',
          tags: ['stores'],
          responses: {
            '200': {
              description: 'List stores',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Store' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Pet: {
          type: 'object',
          properties: {
            status: { $ref: '#/components/schemas/PetStatus' },
            error: { $ref: '#/components/schemas/SharedError' },
          },
        },
        Store: {
          type: 'object',
          properties: {
            status: { $ref: '#/components/schemas/StoreStatus' },
            error: { $ref: '#/components/schemas/SharedError' },
          },
        },
        PetStatus: { type: 'string', enum: ['available', 'sold'] },
        StoreStatus: { type: 'string', enum: ['open', 'closed'] },
        SharedError: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
        },
      },
    },
  };

  it('works with split mode (not just tags-split)', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC_WITH_TAGS },
          output: {
            target: './endpoints.ts',
            mode: 'split',
            schemas: { path: './model', type: 'typescript', splitByTags: true },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const modelDir = path.join(workspace, 'model');
      expect(fs.existsSync(modelDir)).toBe(true);

      const entries = await fs.promises.readdir(modelDir);
      const subdirs: string[] = [];
      for (const entry of entries) {
        const stat = await fs.promises.stat(path.join(modelDir, entry));
        if (stat.isDirectory()) subdirs.push(entry);
      }
      expect(subdirs).toContain('pets');
      expect(fs.existsSync(path.join(modelDir, 'pets', 'pet.ts'))).toBe(true);
      expect(fs.existsSync(path.join(modelDir, 'index.ts'))).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('rejects splitByTags with operationSchemas', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC_WITH_TAGS },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            schemas: { path: './model', type: 'typescript', splitByTags: true },
            operationSchemas: './ops',
          },
        },
        workspace,
      );

      await expect(generateSpec(workspace, options)).rejects.toThrow(
        'schemas.splitByTags cannot be used with output.operationSchemas',
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('generates tag-split schema directories with splitByTags', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC_WITH_TAGS },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            schemas: { path: './model', type: 'typescript', splitByTags: true },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const modelDir = path.join(workspace, 'model');
      expect(fs.existsSync(modelDir)).toBe(true);

      const entries = await fs.promises.readdir(modelDir);
      const subdirs: string[] = [];
      for (const entry of entries) {
        const stat = await fs.promises.stat(path.join(modelDir, entry));
        if (stat.isDirectory()) subdirs.push(entry);
      }
      expect(subdirs).toContain('pets');
      expect(fs.existsSync(path.join(modelDir, 'pets', 'pet.ts'))).toBe(true);
      expect(fs.existsSync(path.join(modelDir, 'index.ts'))).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('routes Angular resource-file schema imports through the same tag map', async () => {
    // The `*.resource.ts` file is rendered during API building, before the mode
    // writers run. It must use the same schema→tag map as the writers.
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC_WITH_TAGS },
          output: {
            target: './endpoints.ts',
            client: 'angular',
            mode: 'tags-split',
            indexFiles: false,
            schemas: {
              path: './model',
              type: 'typescript',
              splitByTags: true,
              importPath: '@acme/models',
            },
            override: { angular: { retrievalClient: 'both' } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const resourceFile = path.join(workspace, 'pets', 'pets.resource.ts');
      expect(fs.existsSync(resourceFile)).toBe(true);

      const resourceContent = await fs.promises.readFile(resourceFile, 'utf8');
      const serviceContent = await fs.promises.readFile(
        path.join(workspace, 'pets', 'pets.service.ts'),
        'utf8',
      );

      // Both files must name the same module for `Pet`: the package
      // specifier, with the tag subdirectory, and no local file extension.
      expect(resourceContent).toContain(`from '@acme/models/pets/pet'`);
      expect(serviceContent).toContain(`from '@acme/models/pets/pet'`);
      expect(resourceContent).not.toMatch(/from\s+['"]\.\.?\//);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('routes Angular resource-file schema imports through schemas.routes (#3964)', async () => {
    // A routed plan owns the file layout. The resource file is rendered before
    // the mode writers run, so without the plan it fell back to the flat
    // layout and imported `../model/pet`, a module that is never written.
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC_WITH_TAGS },
          output: {
            target: './endpoints.ts',
            client: 'angular',
            mode: 'tags-split',
            indexFiles: false,
            schemas: {
              path: './model',
              type: 'typescript',
              routes: { default: 'models', enum: 'enums' },
            },
            override: { angular: { retrievalClient: 'both' } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const resourceContent = await fs.promises.readFile(
        path.join(workspace, 'pets', 'pets.resource.ts'),
        'utf8',
      );
      const serviceContent = await fs.promises.readFile(
        path.join(workspace, 'pets', 'pets.service.ts'),
        'utf8',
      );

      // The route directory is on both sides, and the module they name is a
      // file that exists.
      expect(resourceContent).toContain(`from '../model/models/pet'`);
      expect(serviceContent).toContain(`from '../model/models/pet'`);
      expect(
        fs.existsSync(path.join(workspace, 'model', 'models', 'pet.ts')),
      ).toBe(true);

      // The flat fallback names a module that was never written.
      expect(resourceContent).not.toMatch(
        /from\s+['"]\.\.\/model\/[A-Za-z]+['"]/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('generates zod schemas with splitByTags', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC_WITH_TAGS },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            schemas: { path: './model', type: 'zod', splitByTags: true },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const modelDir = path.join(workspace, 'model');
      expect(fs.existsSync(modelDir)).toBe(true);

      const entries = await fs.promises.readdir(modelDir);
      const subdirs: string[] = [];
      for (const entry of entries) {
        const stat = await fs.promises.stat(path.join(modelDir, entry));
        if (stat.isDirectory()) subdirs.push(entry);
      }
      expect(subdirs).toContain('pets');

      expect(fs.existsSync(path.join(modelDir, 'pets', 'pet.zod.ts'))).toBe(
        true,
      );
      expect(fs.existsSync(path.join(modelDir, 'index.ts'))).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('combines route and tag directories with a shared scope', async () => {
    const workspace = await createTempWorkspace();
    const schemasDir = path.join(workspace, 'schemas');

    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC_WITH_TAGS_AND_SHARED_SCHEMAS },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            client: 'fetch',
            indexFiles: true,
            schemas: {
              path: './schemas',
              type: 'typescript',
              splitByTags: true,
              routes: { default: 'models', enum: 'types' },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      expect(fs.existsSync(path.join(schemasDir, 'models/pets/pet.ts'))).toBe(
        true,
      );
      expect(
        fs.existsSync(path.join(schemasDir, 'models/stores/store.ts')),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(schemasDir, 'models/shared/sharedError.ts')),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(schemasDir, 'types/pets/petStatus.ts')),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(schemasDir, 'types/stores/storeStatus.ts')),
      ).toBe(true);

      const pet = await fs.promises.readFile(
        path.join(schemasDir, 'models/pets/pet.ts'),
        'utf8',
      );
      expect(pet).toContain("from '../../types/pets/petStatus'");
      expect(pet).toContain("from '../shared/sharedError'");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('combines route and tag directories with a shared scope for zod', async () => {
    const workspace = await createTempWorkspace();
    const schemasDir = path.join(workspace, 'schemas');

    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC_WITH_TAGS_AND_SHARED_SCHEMAS },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            client: 'fetch',
            indexFiles: true,
            schemas: {
              path: './schemas',
              type: 'zod',
              splitByTags: true,
              routes: { default: 'models', enum: 'types' },
            },
            override: { zod: { generateReusableSchemas: true } },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      expect(
        fs.existsSync(path.join(schemasDir, 'models/pets/pet.zod.ts')),
      ).toBe(true);
      expect(
        fs.existsSync(
          path.join(schemasDir, 'models/shared/sharedError.zod.ts'),
        ),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(schemasDir, 'types/pets/petStatus.zod.ts')),
      ).toBe(true);

      const pet = await fs.promises.readFile(
        path.join(schemasDir, 'models/pets/pet.zod.ts'),
        'utf8',
      );
      expect(pet).toContain("from '../../types/pets/petStatus.zod'");
      expect(pet).toContain("from '../shared/sharedError.zod'");

      const modelsIndex = await fs.promises.readFile(
        path.join(schemasDir, 'models/index.ts'),
        'utf8',
      );
      expect(modelsIndex).toContain("export * from './pets/index';");
      expect(modelsIndex).toContain("export * from './shared/index';");
      expect(modelsIndex).toContain("export * from './stores/index';");

      const rootIndex = await fs.promises.readFile(
        path.join(schemasDir, 'index.ts'),
        'utf8',
      );
      expect(rootIndex).toContain("export * from './models/index';");
      expect(rootIndex).toContain("export * from './types/index';");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - zod schemas with a custom fileExtension', () => {
  // A user-set `fileExtension` also becomes `schemaFileExtension`, so the zod
  // writer emits `pet.gen.ts` and not `pet.zod.ts`. Imports used to keep a
  // hardcoded `.zod`, so they named a file that was never written.
  it('imports the file name that the zod writer emits', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'fetch',
            indexFiles: false,
            fileExtension: '.gen.ts',
            schemas: { path: './model', type: 'zod' },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      expect(fs.existsSync(path.join(workspace, 'model', 'pet.gen.ts'))).toBe(
        true,
      );

      const endpoints = await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );
      expect(endpoints).toContain(`from './model/pet.gen'`);
      expect(endpoints).not.toContain('.zod');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - zod schemas for shared responses and request bodies (#4316)', () => {
  it.each(['inline', 'directory', 'collision'])(
    'distinguishes reusable component aliases from duplicate declarations (%s)',
    async (mode) => {
      const workspace = await createTempWorkspace();
      const json = (name: string) => ({
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${name}` },
          },
        },
      });
      try {
        const options = await normalizeOptions(
          {
            input: {
              target: {
                ...PETSTORE_SPEC,
                components: {
                  schemas: {
                    ...PETSTORE_SPEC.components?.schemas,
                    PetResponse: { type: 'string' },
                    DataBody: { $ref: '#/components/schemas/Pet' },
                    Bytes: { type: 'string', format: 'binary' },
                  },
                  responses: {
                    Pet: {
                      description: 'Pet',
                      ...json(mode === 'collision' ? 'Pet' : 'PetResponse'),
                    },
                  },
                  requestBodies: {
                    Data: { $ref: '#/components/requestBodies/Shared' },
                    Shared: json('DataBody'),
                    Upload: { $ref: '#/components/requestBodies/Mixed' },
                    Mixed: {
                      content: {
                        ...json('Pet').content,
                        'application/octet-stream': {
                          schema: { $ref: '#/components/schemas/Bytes' },
                        },
                      },
                    },
                  },
                },
              },
            },
            output: {
              client: 'zod',
              target: './api.ts',
              schemas: mode === 'inline' ? undefined : './model',
              override: { zod: { generateReusableSchemas: true } },
            },
          },
          workspace,
        );
        if (mode === 'collision') {
          await expect(generateSpec(workspace, options)).rejects.toThrow(
            'both resolve to the export name "PetResponse"',
          );
          return;
        }
        await generateSpec(workspace, options);
        const files = Object.values(await readFilesRecursively(workspace)).join(
          '\n',
        );
        expect(
          files.match(/export const PetResponse = zod\.string\(/g),
        ).toHaveLength(1);
        expect(files.match(/export const DataBody = Pet\b/g)).toHaveLength(1);
        expect(files).toContain('UploadBody = zod.union([Bytes,Pet])');
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it.each([
    { generateReusableSchemas: false, schema: undefined, binary: false },
    { generateReusableSchemas: true, schema: undefined, binary: false },
    { generateReusableSchemas: true, schema: {}, binary: false },
    { generateReusableSchemas: false, schema: undefined, binary: true },
    { generateReusableSchemas: true, schema: {}, binary: true },
    { generateReusableSchemas: true, schema: { title: 'File' }, binary: true },
  ])(
    'matches component exports and MSW body types (binary: $binary, reusable: $generateReusableSchemas, schema: $schema)',
    async ({ generateReusableSchemas, schema, binary }) => {
      const workspace = await createTempWorkspace();
      const contentType = binary
        ? 'application/octet-stream'
        : 'application/json';
      try {
        const options = await normalizeOptions(
          {
            input: {
              target: {
                ...PETSTORE_SPEC,
                paths: {
                  '/pets': {
                    get: {
                      operationId: 'downloadPets',
                      responses: {
                        '200': { $ref: '#/components/responses/Download' },
                      },
                    },
                    post: {
                      operationId: 'createPet',
                      requestBody: { $ref: '#/components/requestBodies/Data' },
                      responses: {
                        '204': { $ref: '#/components/responses/Empty' },
                      },
                    },
                    put: {
                      operationId: 'uploadFile',
                      requestBody: { $ref: '#/components/requestBodies/File' },
                      responses: { '204': { description: 'Uploaded' } },
                    },
                    patch: {
                      operationId: 'uploadTemplate',
                      requestBody: {
                        $ref: '#/components/requestBodies/Template',
                      },
                      responses: { '204': { description: 'Uploaded' } },
                    },
                  },
                },
                components: {
                  schemas: {
                    FileBody: {},
                    Bytes: { type: 'string', format: 'binary' },
                    Attachment: {
                      $ref: '#/components/schemas/FileBody',
                      description: 'Attachment',
                    },
                  },
                  requestBodies: {
                    Data: { content: { [contentType]: { schema } } },
                    File: {
                      content: {
                        'image/png': {},
                        'application/octet-stream': {
                          schema: { $ref: '#/components/schemas/FileBody' },
                        },
                        'application/pdf': {
                          schema: { $ref: '#/components/schemas/Bytes' },
                        },
                      },
                    },
                    Template: {
                      required: true,
                      content: {
                        'image/png': {},
                        'application/octet-stream': {
                          schema: {
                            $ref: '#/components/schemas/Attachment',
                            default: 'sample',
                          },
                        },
                        'application/pdf': { schema: { default: 'alternate' } },
                      },
                    },
                    Upload: { $ref: '#/components/requestBodies/Mixed' },
                    Mixed: {
                      content: {
                        'application/json': { schema: { type: 'object' } },
                        'image/png': {},
                      },
                    },
                  },
                  responses: {
                    Empty: { description: 'No content' },
                    Download: {
                      description: 'File',
                      content: { 'application/octet-stream': { schema } },
                    },
                    Fallback: {
                      description: 'File with a default value',
                      content: {
                        'application/octet-stream': {
                          schema: { default: 'sample' },
                        },
                      },
                    },
                  },
                },
              },
            },
            output: {
              client: 'fetch',
              target: './api.ts',
              mode: 'tags-operations-split',
              schemas: { type: 'zod', path: './model' },
              mock: true,
              override: {
                fetch: { runtimeValidation: true },
                zod: { generateReusableSchemas },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const files = await readFilesRecursively(workspace);
        for (const [file, name, validator] of [
          ['emptyResponse', 'EmptyResponse', 'unknown()'],
          ['downloadResponse', 'DownloadResponse', 'instanceof(Blob)'],
          [
            'fallbackResponse',
            'FallbackResponse',
            'union([zod.undefined().transform(',
          ],
          ['dataBody', 'DataBody', binary ? 'instanceof(Blob)' : 'unknown()'],
        ]) {
          const model = files[`model/${file}.zod.ts`];
          expect(model).toContain(`export const ${name} = zod.${validator}`);
          expect(model).toContain(
            `export type ${name}Output = zod.output<typeof ${name}>`,
          );
        }
        const template = files['model/templateBody.zod.ts'];
        // The first matching union member supplies the default.
        expect(template).toMatch(/`sample`.*`alternate`/s);
        expect(template).toContain('zod.undefined().transform(');
        expect(template).toContain(".describe('Attachment')");
        expect(files['default/upload-template.msw.ts']).toContain(
          "http.patch<PathParams, Blob>('*/pets'",
        );
        expect(files['model/uploadBody.zod.ts']).toContain(
          'zod.union([zod.instanceof(Blob),',
        );
        const operation = files['default/create-pet.ts'];
        expect(operation).toContain('EmptyResponse.parse(');
        expect(operation).toMatch(
          /import \{\s*EmptyResponse\s*\} from '\.\.\/model'/,
        );
        expect(files['default/create-pet.msw.ts']).toContain(
          binary
            ? "http.post<PathParams, DataBody>('*/pets'"
            : "http.post('*/pets'",
        );
        expect(files['default/download-pets.faker.ts']).toContain('new Blob(');
        const fileBody = files['model/fileBody.zod.ts'];
        expect(fileBody.match(/export const FileBody =/g)).toHaveLength(1);
        expect(fileBody).toContain('FileBody = zod.unknown()');
        expect(files['default/upload-file.msw.ts']).toContain(
          "http.put<PathParams, Blob>('*/pets'",
        );
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('writes a zod schema for every shared component the client imports', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: {
            target: {
              openapi: '3.1.0',
              info: { title: 'Shared components', version: '1.0.0' },
              paths: {
                '/pets': {
                  post: {
                    operationId: 'createPet',
                    requestBody: { $ref: '#/components/requestBodies/PetBody' },
                    responses: {
                      '200': { $ref: '#/components/responses/PetCreated' },
                      '400': { $ref: '#/components/responses/BadRequest' },
                    },
                  },
                },
              },
              components: {
                schemas: {
                  Error: {
                    type: 'object',
                    required: ['message'],
                    properties: { message: { type: 'string' } },
                  },
                },
                requestBodies: {
                  PetBody: {
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: { name: { type: 'string' } },
                        },
                      },
                    },
                  },
                },
                responses: {
                  PetCreated: {
                    description: 'Created',
                    content: {
                      'application/json': {
                        schema: {
                          type: 'object',
                          properties: { id: { type: 'integer' } },
                        },
                      },
                    },
                  },
                  BadRequest: {
                    description: 'Bad request',
                    content: {
                      'application/json': {
                        schema: { $ref: '#/components/schemas/Error' },
                      },
                    },
                  },
                },
              },
            },
          },
          output: {
            target: './endpoints.ts',
            client: 'fetch',
            schemas: { path: './model', type: 'zod' },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const model = path.join(workspace, 'model');
      const readSchema = (file: string) =>
        fs.promises.readFile(path.join(model, `${file}.zod.ts`), 'utf8');

      expect(await readSchema('petBodyBody')).toContain(
        'export const PetBodyBody = zod.object({',
      );
      expect(await readSchema('petCreatedResponse')).toContain(
        'export const PetCreatedResponse = zod.object({',
      );
      expect(await readSchema('badRequestResponse')).toContain(
        'export const BadRequestResponse = zod.object({',
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - zod schemas for false content schemas (#4323)', () => {
  const json = (schema: unknown) => ({
    content: { 'application/json': { schema } },
  });
  const spec = {
    openapi: '3.1.0',
    info: { title: 'False content schemas', version: '1.0.0' },
    paths: {
      '/pets': {
        post: {
          operationId: 'createPet',
          requestBody: { $ref: '#/components/requestBodies/NoBody' },
          responses: {
            '204': { description: 'Created' },
            '410': { $ref: '#/components/responses/Gone' },
            '415': { $ref: '#/components/responses/Mixed' },
          },
        },
      },
      '/nothing': {
        put: {
          operationId: 'putNothing',
          requestBody: json(false),
          responses: {
            '200': {
              description: 'OK',
              ...json({ $ref: '#/components/schemas/Nothing' }),
            },
            '422': { description: 'Never sent', ...json(false) },
          },
        },
      },
    },
    components: {
      schemas: { Nothing: false },
      requestBodies: { NoBody: json(false) },
      responses: {
        Gone: { description: 'Gone', ...json(false) },
        Mixed: {
          description: 'Mixed',
          content: {
            'application/json': { schema: false },
            'text/plain': { schema: { type: 'string' } },
          },
        },
      },
    },
  } as unknown as OpenApiDocument;

  it.each([
    { mode: 'split' as const, schemasPath: './model', reusable: false },
    { mode: 'single' as const, schemasPath: './model.zod.ts', reusable: false },
    { mode: 'single' as const, schemasPath: './model.zod.ts', reusable: true },
  ])(
    'writes zod.never() schemas in $mode mode (reusable: $reusable)',
    async ({ mode, schemasPath, reusable }) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: {
              target: './endpoints.ts',
              client: 'fetch',
              schemas: { path: schemasPath, type: 'zod', mode },
              override: { zod: { generateReusableSchemas: reusable } },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);

        const output = path.join(workspace, schemasPath);
        const files = fs.statSync(output).isDirectory()
          ? (await readdir(output)).map((file) => path.join(output, file))
          : [output];
        const schemas = (
          await Promise.all(
            files.map((file) => fs.promises.readFile(file, 'utf8')),
          )
        ).join('\n');

        for (const name of [
          'GoneResponse',
          'NoBodyBody',
          'Nothing',
          'PutNothingBody',
        ]) {
          expect(schemas).toMatch(
            new RegExp(`^export const ${name} = zod\\.never\\(\\);?$`, 'm'),
          );
        }
        // `false` adds nothing next to another content type
        expect(schemas).toMatch(
          /^export const MixedResponse = zod\.string\(\);?$/m,
        );
        // the inline `false` response is the built-in `never`, not a named schema
        expect(schemas).not.toMatch(/^export const never\b/m);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('generateSpec - normalizeOptions pathless schemas object', () => {
  // Regression: a `schemas` object with no `path` (e.g. `schemas: { type: 'zod' }`)
  // normalized to an undefined path, which `clean: true` then resolved to the
  // current working directory and wiped.
  it('rejects a schemas object without a path', async () => {
    const workspace = await createTempWorkspace();

    try {
      await expect(
        normalizeOptions(
          {
            input: { target: PETSTORE_SPEC },
            output: {
              target: './src/generated/api.ts',
              schemas: { type: 'zod' } as never,
            },
          },
          workspace,
        ),
      ).rejects.toThrow(/schemas\.path` is required/);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - returnTypesToWrite isolation across tags (#3685)', () => {
  it("each tag emits its own *Result type, not the other tag's", async () => {
    const SPEC: OpenApiDocument = {
      openapi: '3.1.0',
      info: { title: 'Collision Demo', version: '1.0.0' },
      paths: {
        '/api/catalog/products': {
          get: {
            tags: ['catalog'],
            operationId: 'getCatalogProducts',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Product' },
                  },
                },
              },
            },
          },
        },
        '/api/inventory/products': {
          get: {
            tags: ['inventory'],
            operationId: 'getInventoryProducts',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Stock' },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Product: {
            type: 'object',
            properties: { id: { type: 'string' } },
          },
          Stock: {
            type: 'object',
            properties: { count: { type: 'integer' } },
          },
        },
      },
    };

    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: SPEC },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            schemas: './model',
            client: 'axios',
            override: {
              operationName: () => 'getProducts',
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const catalogContent = await fs.promises.readFile(
        path.join(workspace, 'catalog', 'catalog.ts'),
        'utf-8',
      );
      const inventoryContent = await fs.promises.readFile(
        path.join(workspace, 'inventory', 'inventory.ts'),
        'utf-8',
      );

      // Both tags share the same operationName (getProducts) via override,
      // but each must emit its own *Result type with the correct schema.
      // Before #3685, the module-level returnTypesToWrite map would
      // overwrite catalog's entry with inventory's.
      expect(catalogContent).toContain('AxiosResponse<Product>');
      expect(catalogContent).not.toContain('AxiosResponse<Stock>');

      expect(inventoryContent).toContain('AxiosResponse<Stock>');
      expect(inventoryContent).not.toContain('AxiosResponse<Product>');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - operationName tuple [methodName, typeName]', () => {
  const GATEWAY_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Gateway', version: '1.0.0' },
    paths: {
      '/api/catalog/items': {
        get: {
          tags: ['catalog'],
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
      },
      '/api/inventory/products': {
        get: {
          tags: ['inventory'],
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
  };

  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  it('decouples method names from type names when operationName returns a tuple', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: GATEWAY_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'axios',
            override: {
              operationName: (_operation, route, verb) => {
                const segments = route.split('/').filter(Boolean);
                return [
                  `${verb}${segments.slice(2).map(cap).join('')}`,
                  `${verb}${segments.slice(1).map(cap).join('')}`,
                ];
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf-8');

      // Method name: bare (no service prefix)
      expect(content).toContain('getItems');
      expect(content).toContain('getProducts');
      // Type name: includes the service segment
      expect(content).toContain('GetCatalogItemsResult');
      expect(content).toContain('GetInventoryProductsResult');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('backward compatible when operationName returns a string', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: GATEWAY_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'axios',
            override: {
              operationName: (_operation, route, verb) => {
                const segments = route.split('/').filter(Boolean);
                return `${verb}${segments.map(cap).join('')}`;
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf-8');

      expect(content).toContain('getApiCatalogItems');
      expect(content).toContain('GetApiCatalogItemsResult');
      expect(content).toContain('getApiInventoryProducts');
      expect(content).toContain('GetApiInventoryProductsResult');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('preserves underscores and $ in overridden operationName (#3775)', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: GATEWAY_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'axios',
            override: {
              operationName: (_operation, route, _verb) => {
                const segments = route.split('/').filter(Boolean);
                return `$${segments.join('_')}`;
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf-8');

      expect(content).toContain('$api_catalog_items');
      expect(content).toContain('$api_inventory_products');
      // Type names are pascal-cased by the getters (pre-existing behavior),
      // only the function/hook names are preserved verbatim per #2040.
      expect(content).toContain('ApiCatalogItemsResult');
      expect(content).toContain('ApiInventoryProductsResult');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('preserves underscores and $ in overridden operationName tuple form (#3775)', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: GATEWAY_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'axios',
            override: {
              operationName: (_operation, route, _verb) => {
                const segments = route.split('/').filter(Boolean);
                // methodName: short, typeName: long; both carry $ and _.
                return [`$${segments.at(-1)}`, `$${segments.join('_')}`];
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf-8');

      // Method name preserved verbatim, including $ and _.
      expect(content).toContain('$items');
      expect(content).toContain('$products');
      // Type name (pascal-cased by getters) carries the longer typeName base.
      expect(content).toContain('ApiCatalogItemsResult');
      expect(content).toContain('ApiInventoryProductsResult');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('produces globally unique type names across tags in tags-split mode', async () => {
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: GATEWAY_SPEC },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            schemas: { path: './model' },
            client: 'axios',
            tagsSplitDeduplication: true,
            override: {
              operationName: (_operation, route, verb) => {
                const segments = route.split('/').filter(Boolean);
                return [
                  `${verb}${segments.slice(2).map(cap).join('')}`,
                  `${verb}${segments.slice(1).map(cap).join('')}`,
                ];
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const catalogFile = path.join(workspace, 'catalog', 'catalog.ts');
      const inventoryFile = path.join(workspace, 'inventory', 'inventory.ts');

      expect(fs.existsSync(catalogFile)).toBe(true);
      expect(fs.existsSync(inventoryFile)).toBe(true);

      const catalogContent = await fs.promises.readFile(catalogFile, 'utf-8');
      const inventoryContent = await fs.promises.readFile(
        inventoryFile,
        'utf-8',
      );

      // Both have the same bare method name (safe — scoped per tag file)
      expect(catalogContent).toContain('getItems');
      expect(inventoryContent).toContain('getProducts');
      expect(catalogContent).not.toContain('getProducts');
      expect(inventoryContent).not.toContain('getItems');

      // Type names are service-prefixed (globally unique — no barrel collision)
      expect(catalogContent).toContain('GetCatalogItemsResult');
      expect(inventoryContent).toContain('GetInventoryProductsResult');
      expect(catalogContent).not.toContain('GetInventoryProductsResult');
      expect(inventoryContent).not.toContain('GetCatalogItemsResult');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // Gateway-style aggregated spec: N services expose the same-shaped route
  // with no operationId, an `operationName` tuple fallback gives them all the
  // same method name, and a schema the gateway deduplicated is owned by a tag
  // that filters.tags excludes.
  it('derives angular ClientResult aliases from the owning operation when method names collide across tags', async () => {
    const STATUS_SPEC: OpenApiDocument = {
      openapi: '3.1.0',
      info: { title: 'Gateway', version: '1.0.0' },
      paths: {
        '/api/catalog/status': {
          get: {
            tags: ['Catalog'],
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: {
                      $ref: '#/components/schemas/StatusResponse',
                    },
                  },
                },
              },
            },
          },
        },
        '/api/inventory/status': {
          get: {
            tags: ['Inventory'],
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    // Identical shape, deduplicated by the gateway onto a
                    // component owned by the excluded Search tag.
                    schema: {
                      $ref: '#/components/schemas/SearchStatusResponse',
                    },
                  },
                },
              },
            },
          },
        },
        '/api/search/status': {
          get: {
            tags: ['Search'],
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: {
                      $ref: '#/components/schemas/SearchStatusResponse',
                    },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          StatusResponse: {
            type: 'object',
            properties: {
              value: { type: 'string' },
              detail: { type: 'string' },
            },
            required: ['value'],
          },
          SearchStatusResponse: {
            type: 'object',
            properties: { value: { type: 'string' } },
            required: ['value'],
          },
        },
      },
    };

    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: {
            target: STATUS_SPEC,
            filters: { tags: ['Catalog', 'Inventory'] },
          },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            schemas: { path: './model', splitByTags: true },
            client: 'angular',
            tagsSplitDeduplication: true,
            override: {
              operationName: (_operation, route, verb) => {
                const segments = route.split('/').filter(Boolean);
                return [
                  `${verb}${segments.slice(2).map(cap).join('')}`,
                  `${verb}${segments.slice(1).map(cap).join('')}`,
                ];
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const catalogFile = path.join(workspace, 'catalog', 'catalog.service.ts');
      const inventoryFile = path.join(
        workspace,
        'inventory',
        'inventory.service.ts',
      );
      expect(fs.existsSync(catalogFile)).toBe(true);
      expect(fs.existsSync(inventoryFile)).toBe(true);

      const catalogContent = await fs.promises.readFile(catalogFile, 'utf-8');
      const inventoryContent = await fs.promises.readFile(
        inventoryFile,
        'utf-8',
      );

      // The alias name AND the referenced schema come from the file's own
      // operation (its route + its response $ref), never from another tag's
      // colliding operation.
      expect(catalogContent).toContain(
        'export type GetCatalogStatusClientResult = NonNullable<StatusResponse>',
      );
      expect(catalogContent).not.toContain('GetInventoryStatusClientResult');
      expect(catalogContent).not.toContain('SearchStatusResponse');

      expect(inventoryContent).toContain(
        'export type GetInventoryStatusClientResult = NonNullable<SearchStatusResponse>',
      );

      // Invariant: every bare identifier an emitted alias references must be
      // importable in the file the alias lands in.
      for (const content of [catalogContent, inventoryContent]) {
        const importedNames = new Set(
          [...content.matchAll(/import type \{([^}]+)\}/g)]
            .flatMap((match) => match[1].split(','))
            .map((name) => name.trim().split(' as ')[0]),
        );
        const referenced = [
          ...content.matchAll(
            /export type \w+ClientResult = NonNullable<([A-Z][A-Za-z0-9]*)>/g,
          ),
        ].map((match) => match[1]);
        expect(referenced.length).toBeGreaterThan(0);
        for (const name of referenced) {
          expect(importedNames.has(name), `${name} is not imported`).toBe(true);
        }
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it.each<OutputMode>(['tags', 'tags-split'])(
    'emits httpResource mutation ClientResult aliases in every tag file (%s)',
    async (mode) => {
      // The per-tag writers build each tag's footer before its header, and
      // httpResource mutations are only rendered inside the header — so the
      // mutation aliases must travel on the operations (`types.result`) rather
      // than through header-time side effects, or these modes lose them.
      // (The tags-operations modes share the ordering but reject the angular
      // client outright, so they cannot regress here.)
      const MUTATIONS_SPEC: OpenApiDocument = {
        openapi: '3.1.0',
        info: { title: 'Gateway', version: '1.0.0' },
        paths: {
          '/api/orders/order': {
            post: {
              tags: ['Orders'],
              operationId: 'postOrder',
              responses: {
                '201': {
                  description: 'created',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/OrderCreated' },
                    },
                  },
                },
              },
            },
          },
          '/api/billing/invoice': {
            post: {
              tags: ['Billing'],
              operationId: 'postInvoice',
              responses: {
                '201': {
                  description: 'created',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/InvoiceCreated' },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            OrderCreated: { type: 'object' },
            InvoiceCreated: { type: 'object' },
          },
        },
      };

      const workspace = await createTempWorkspace();

      try {
        const options = await normalizeOptions(
          {
            input: { target: MUTATIONS_SPEC },
            output: {
              target: './endpoints.ts',
              mode,
              client: 'angular',
              override: {
                angular: { client: 'httpResource' },
              },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);

        for (const [tag, name, component] of [
          ['orders', 'PostOrder', 'OrderCreated'],
          ['billing', 'PostInvoice', 'InvoiceCreated'],
        ] as const) {
          // tags-split nests one service file per tag; tags writes them flat.
          const serviceFile =
            mode === 'tags-split'
              ? path.join(workspace, tag, `${tag}.service.ts`)
              : path.join(workspace, `${tag}.ts`);
          expect(fs.existsSync(serviceFile), serviceFile).toBe(true);
          const content = await fs.promises.readFile(serviceFile, 'utf-8');
          expect(content).toContain(
            `export type ${name}ClientResult = NonNullable<${component}>`,
          );
        }
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('decouples swr hook names from error type names', async () => {
    const workspace = await createTempWorkspace();
    const targetFile = path.join(workspace, 'endpoints.ts');

    try {
      const options = await normalizeOptions(
        {
          input: { target: GATEWAY_SPEC },
          output: {
            target: './endpoints.ts',
            client: 'swr',
            override: {
              swr: { useInfinite: false, generateErrorTypes: true },
              operationName: (_operation, route, verb) => {
                const segments = route.split('/').filter(Boolean);
                return [
                  `${verb}${segments.slice(2).map(cap).join('')}`,
                  `${verb}${segments.slice(1).map(cap).join('')}`,
                ];
              },
            },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const content = await fs.promises.readFile(targetFile, 'utf-8');

      // Hook name uses bare method name
      expect(content).toContain('useGetItems');
      expect(content).toContain('useGetProducts');
      // Error type uses service-prefixed type name
      expect(content).toContain('GetCatalogItemsQueryError');
      expect(content).toContain('GetInventoryProductsQueryError');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

const ACTIVITY_SPEC: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'Activity', version: '1.0.0' },
  paths: {
    '/activities': {
      get: {
        operationId: 'getActivities',
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Activity' },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Activity: {
        type: 'object',
        properties: { id: { type: 'string' } },
      },
      ActivityDto: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
    },
  },
};

const MASTER_SPEC: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'Master', version: '1.0.0' },
  paths: {
    '/masters': {
      get: {
        operationId: 'getMasters',
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Master' },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Master: {
        type: 'object',
        properties: { id: { type: 'string' } },
      },
      MasterDto: {
        type: 'object',
        properties: { name: { type: 'string' } },
      },
    },
  },
};

describe('generateSpec - Angular tag-scoped service method names', () => {
  // Gateway-style aggregated spec: distinct operationIds, but the
  // `operationName` tuple fallback gives operations in different tags the
  // same method name. Each tag renders its own service class in `tags-split`
  // mode, so the bare method name is legal in both classes — while every
  // module-level export (type aliases, mock handlers, barrels) stays
  // output-globally unique through `operationName` / `typeName`.
  const statusOperation = (tags: string[] | undefined, schema: string) => ({
    ...(tags ? { tags } : {}),
    responses: {
      '200': {
        description: 'ok',
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${schema}` },
          },
        },
      },
    },
  });

  const STATUS_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Gateway', version: '1.0.0' },
    paths: {
      '/api/catalog/status': {
        get: statusOperation(['Catalog'], 'StatusResponse'),
      },
      '/api/inventory/status': {
        get: statusOperation(['Inventory'], 'SearchStatusResponse'),
      },
      '/api/search/status': {
        get: statusOperation(['Search'], 'SearchStatusResponse'),
      },
    },
    components: {
      schemas: {
        StatusResponse: {
          type: 'object',
          required: ['value'],
          properties: { value: { type: 'string' } },
        },
        SearchStatusResponse: {
          type: 'object',
          required: ['value'],
          properties: { value: { type: 'string' } },
        },
      },
    },
  };

  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  const methodTupleOverride = (
    _operation: unknown,
    route: string,
    verb: string,
  ): [string, string] => {
    const segments = route.split('/').filter(Boolean);
    return [
      `${verb}${cap(segments.at(-1) ?? '')}`,
      `${verb}${segments.slice(1).map(cap).join('')}`,
    ];
  };

  const statusPath = (route: string) =>
    STATUS_SPEC.paths?.[route] as NonNullable<OpenApiDocument['paths']>[string];

  const generateStatusOutput = async (
    paths: OpenApiDocument['paths'],
    filtersTags?: string[],
  ) => {
    const workspace = await createTempWorkspace();

    const options = await normalizeOptions(
      {
        input: {
          target: { ...STATUS_SPEC, paths },
          ...(filtersTags ? { filters: { tags: filtersTags } } : undefined),
        },
        output: {
          target: './endpoints.ts',
          mode: 'tags-split',
          schemas: { path: './model', splitByTags: true },
          client: 'angular',
          indexFiles: true,
          tagsSplitDeduplication: true,
          override: { operationName: methodTupleOverride },
        },
      },
      workspace,
    );

    await generateSpec(workspace, options);
    return workspace;
  };

  const readGenerated = (workspace: string, file: string) =>
    fs.promises.readFile(path.join(workspace, file), 'utf-8');

  const assertTagFileOwnsItsOperation = async (
    workspace: string,
    tag: string,
    expected: {
      route: string;
      alias: string;
      schema: string;
      otherAlias: string;
      otherSchema: string;
    },
  ) => {
    const content = await readGenerated(
      workspace,
      path.join(tag.toLowerCase(), `${tag.toLowerCase()}.service.ts`),
    );

    // Both service classes keep the bare method name.
    expect(content.match(/^  getStatus[<(]/gm)).toHaveLength(1);
    // Each method calls its own route.
    expect(content).toContain(`\`${expected.route}\``);
    // Each file emits its own result alias and imports its own schema.
    expect(content).toContain(
      `export type ${expected.alias} = NonNullable<${expected.schema}>`,
    );
    expect(content).not.toContain(expected.otherAlias);
    expect(content).not.toContain(`NonNullable<${expected.otherSchema}>`);
    expect(content).toMatch(
      new RegExp(`import type \\{[^}]*\\b${expected.schema}\\b[^}]*\\}`),
    );
  };

  const CATALOG_TAG = {
    route: '/api/catalog/status',
    alias: 'GetCatalogStatusClientResult',
    schema: 'StatusResponse',
    otherAlias: 'GetInventoryStatusClientResult',
    otherSchema: 'SearchStatusResponse',
  };

  const INVENTORY_TAG = {
    route: '/api/inventory/status',
    alias: 'GetInventoryStatusClientResult',
    schema: 'SearchStatusResponse',
    otherAlias: 'GetCatalogStatusClientResult',
    otherSchema: 'StatusResponse',
  };

  it('keeps the bare method name in both service classes', async () => {
    const workspace = await generateStatusOutput(STATUS_SPEC.paths, [
      'Catalog',
      'Inventory',
    ]);

    try {
      await assertTagFileOwnsItsOperation(workspace, 'Catalog', CATALOG_TAG);
      await assertTagFileOwnsItsOperation(
        workspace,
        'Inventory',
        INVENTORY_TAG,
      );

      // The client barrel re-exports both service files; module-level type
      // exports remain unique (one alias name per operation, via typeName).
      const barrel = await readGenerated(workspace, 'index.ts');
      expect(barrel).toContain('./catalog/catalog.service');
      expect(barrel).toContain('./inventory/inventory.service');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('is stable under reversed path insertion order', async () => {
    const workspace = await generateStatusOutput(
      {
        '/api/inventory/status': statusPath('/api/inventory/status'),
        '/api/catalog/status': statusPath('/api/catalog/status'),
        '/api/search/status': statusPath('/api/search/status'),
      },
      ['Catalog', 'Inventory'],
    );

    try {
      await assertTagFileOwnsItsOperation(workspace, 'Catalog', CATALOG_TAG);
      await assertTagFileOwnsItsOperation(
        workspace,
        'Inventory',
        INVENTORY_TAG,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps the bare method name when the competing tag is filtered out', async () => {
    // Filter direction matters: keep the operation that was globally
    // suffixed in the unfiltered run (Inventory owned `getStatus2`), and
    // assert no ghost suffix survives into the filtered output.
    const workspace = await generateStatusOutput(STATUS_SPEC.paths, [
      'Inventory',
    ]);

    try {
      expect(fs.existsSync(path.join(workspace, 'catalog'))).toBe(false);

      await assertTagFileOwnsItsOperation(
        workspace,
        'Inventory',
        INVENTORY_TAG,
      );
      const content = await readGenerated(
        workspace,
        path.join('inventory', 'inventory.service.ts'),
      );
      expect(content).not.toContain('getStatus2');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('applies the same class scoping when route normalization derives equal ids', async () => {
    // No operationId: the ids are derived from the routes, and `/pet.info`
    // and `/pet-info` sanitize to the same `GetCatalogPetInfo`. The two
    // operations live in different tags, so both keep the bare method name
    // while the module-level spellings stay disambiguated.
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: {
            target: {
              ...STATUS_SPEC,
              paths: {
                '/catalog/pet.info': {
                  get: statusOperation(['Catalog'], 'StatusResponse'),
                },
                '/catalog/pet-info': {
                  get: statusOperation(['Inventory'], 'SearchStatusResponse'),
                },
              },
            },
          },
          output: {
            target: './endpoints.ts',
            mode: 'tags-split',
            schemas: { path: './model', splitByTags: true },
            client: 'angular',
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      for (const [tag, schema] of [
        ['catalog', 'StatusResponse'],
        ['inventory', 'SearchStatusResponse'],
      ] as const) {
        const content = await readGenerated(
          workspace,
          path.join(tag, `${tag}.service.ts`),
        );
        // Both survive generation with the same bare method name, each
        // referencing its own response schema.
        expect(content.match(/^  getCatalogPetInfo[<(]/gm)).toHaveLength(1);
        expect(content).toContain(`NonNullable<${schema}>`);
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  const COLLIDING_METHOD_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Colliding methods', version: '1.0.0' },
    paths: {
      '/a': { get: statusOperation(['TagA'], 'StatusResponse') },
      '/b': { get: statusOperation(['TagB'], 'SearchStatusResponse') },
    },
    components: STATUS_SPEC.components,
  };

  const generateCollidingOutput = async (
    spec: OpenApiDocument,
    outputOverride: Record<string, unknown> = {},
    outputExtra: Record<string, unknown> = {},
  ) => {
    const workspace = await createTempWorkspace();
    const options = await normalizeOptions(
      {
        input: { target: spec },
        output: {
          target: './endpoints.ts',
          mode: 'tags-split',
          schemas: { path: './model' },
          client: 'angular',
          override: { operationName: () => 'getStatus', ...outputOverride },
          ...outputExtra,
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    return workspace;
  };

  it('keeps disambiguating same-class method-name collisions', async () => {
    const workspace = await generateCollidingOutput({
      ...COLLIDING_METHOD_SPEC,
      paths: {
        '/a': { get: statusOperation(['TagA'], 'StatusResponse') },
        '/b': { get: statusOperation(['TagA'], 'SearchStatusResponse') },
      },
    });

    try {
      const content = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      expect(content.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(content.match(/^  getStatus2[<(]/gm)).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('treats tags that normalize to the same bucket as one class scope', async () => {
    const workspace = await generateCollidingOutput({
      ...COLLIDING_METHOD_SPEC,
      paths: {
        '/a': { get: statusOperation(['Tag A'], 'StatusResponse') },
        '/b': { get: statusOperation(['tag-a'], 'SearchStatusResponse') },
      },
    });

    try {
      const content = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      expect(content.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(content.match(/^  getStatus2[<(]/gm)).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('reserves untagged operations in the canonical default bucket', async () => {
    const workspace = await generateCollidingOutput({
      ...COLLIDING_METHOD_SPEC,
      paths: {
        '/a': { get: statusOperation(undefined, 'StatusResponse') },
        '/b': { get: statusOperation(undefined, 'SearchStatusResponse') },
        '/c': { get: statusOperation(['TagA'], 'StatusResponse') },
      },
    });

    try {
      const defaultContent = await readGenerated(
        workspace,
        path.join('default', 'default.service.ts'),
      );
      expect(defaultContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(defaultContent.match(/^  getStatus2[<(]/gm)).toHaveLength(1);

      // The tagged class is a different scope: it keeps the bare name even
      // though both untagged operations already claimed spellings globally.
      const taggedContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      expect(taggedContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(taggedContent).not.toContain('getStatus3');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('routes multi-tag operations through their first tag', async () => {
    const workspace = await generateCollidingOutput({
      ...COLLIDING_METHOD_SPEC,
      paths: {
        '/a': { get: statusOperation(['TagA', 'TagB'], 'StatusResponse') },
        '/b': { get: statusOperation(['TagB'], 'SearchStatusResponse') },
      },
    });

    try {
      // `/a` belongs to TagA's bucket (first tag), so TagB's class only sees
      // `/b` — one bare method, no suffix.
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.service.ts'),
      );
      expect(tagBContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(tagBContent).not.toContain('getStatus2');

      const tagAContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      expect(tagAContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('selects the reservation scope per operation, not per path', async () => {
    const workspace = await generateCollidingOutput({
      ...COLLIDING_METHOD_SPEC,
      paths: {
        '/a': {
          get: statusOperation(['TagA'], 'StatusResponse'),
          put: statusOperation(['TagB'], 'SearchStatusResponse'),
        },
      },
    });

    try {
      // Two verbs on one path, different tags: each scope reserves its own
      // spelling, so both keep the bare method name in their own class.
      const tagAContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.service.ts'),
      );
      expect(tagAContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(tagBContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('does not let an excluded deprecated operation consume a local name', async () => {
    const workspace = await generateCollidingOutput(
      {
        ...COLLIDING_METHOD_SPEC,
        paths: {
          '/a': {
            get: {
              ...statusOperation(['TagA'], 'StatusResponse'),
              deprecated: true,
            },
          },
          '/b': { get: statusOperation(['TagA'], 'SearchStatusResponse') },
        },
      },
      { useDeprecatedOperations: false },
    );

    try {
      const content = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      expect(content.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(content).not.toContain('getStatus2');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps content-type variant method names collision-safe', async () => {
    const workspace = await generateCollidingOutput(
      {
        ...COLLIDING_METHOD_SPEC,
        paths: {
          '/a': {
            put: {
              tags: ['TagA'],
              requestBody: {
                content: {
                  'application/json': { schema: { type: 'object' } },
                  'multipart/form-data': { schema: { type: 'object' } },
                },
              },
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/StatusResponse' },
                    },
                  },
                },
              },
            },
          },
          '/b': { put: statusOperation(['TagB'], 'SearchStatusResponse') },
        },
      },
      { splitByContentType: true, operationName: () => 'update' },
    );

    try {
      const tagAContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.service.ts'),
      );
      // Variants stay distinct within their class.
      expect(tagAContent.match(/^  updateWithJson[<(]/gm)).toHaveLength(1);
      expect(tagAContent.match(/^  updateWithFormData[<(]/gm)).toHaveLength(1);
      // The other tag keeps the bare name; global module-level spellings
      // remain distinct (updateWithJson / update2).
      expect(tagBContent.match(/^  update[<(]/gm)).toHaveLength(1);
      expect(tagBContent).not.toContain('updateWithJson');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps MSW handler names globally unique while methods share a name', async () => {
    const workspace = await generateCollidingOutput(
      COLLIDING_METHOD_SPEC,
      {},
      { mock: true },
    );

    try {
      const catalogMock = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.msw.ts'),
      );
      const inventoryMock = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.msw.ts'),
      );
      // Handlers derive from the globally unique operationName, so the two
      // same-named methods cannot produce ambiguous module-level exports.
      expect(catalogMock).toContain('getGetStatusMockHandler');
      expect(catalogMock).not.toContain('getGetStatus2MockHandler');
      expect(inventoryMock).toContain('getGetStatus2MockHandler');
      expect(inventoryMock).not.toContain('getGetStatusMockHandler');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps global disambiguation for function clients', async () => {
    const workspace = await generateCollidingOutput(
      COLLIDING_METHOD_SPEC,
      {},
      {
        client: 'fetch',
      },
    );

    try {
      const tagAContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.ts'),
      );
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.ts'),
      );
      // Module-level functions have no class scope to relax into.
      expect(tagAContent).toMatch(/export const getStatus =/);
      expect(tagBContent).toMatch(/export const getStatus2 =/);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps global disambiguation for Angular httpResource module functions', async () => {
    const workspace = await generateCollidingOutput(COLLIDING_METHOD_SPEC, {
      angular: { retrievalClient: 'httpResource' },
    });

    try {
      // Resource functions are module-level exports, so the second operation
      // keeps its globally suffixed name.
      const tagAContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.service.ts'),
      );
      expect(tagAContent).toMatch(
        /export function getStatusResource.*HttpResourceRef/s,
      );
      expect(tagBContent).toMatch(
        /export function getStatus2Resource.*HttpResourceRef/s,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps bare class methods with Angular retrievalClient both (#4424)', async () => {
    const workspace = await generateCollidingOutput(COLLIDING_METHOD_SPEC, {
      angular: { retrievalClient: 'both' },
    });

    try {
      for (const tag of ['tag-a', 'tag-b']) {
        const service = await readGenerated(
          workspace,
          path.join(tag, `${tag}.service.ts`),
        );
        expect(service.match(/^  getStatus[<(]/gm)).toHaveLength(1);
        expect(service).not.toMatch(/^  getStatus2[<(]/m);
      }
      // Resource functions are module-level exports and stay globally unique.
      expect(
        await readGenerated(workspace, path.join('tag-a', 'tag-a.resource.ts')),
      ).toMatch(/export function getStatusResource\(/);
      expect(
        await readGenerated(workspace, path.join('tag-b', 'tag-b.resource.ts')),
      ).toMatch(/export function getStatus2Resource\(/);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('names Angular resource functions from the tuple type name (#4424)', async () => {
    const workspace = await generateCollidingOutput(COLLIDING_METHOD_SPEC, {
      angular: { retrievalClient: 'both' },
      operationName: (_operation: unknown, route: string): [string, string] => [
        'getStatus',
        route === '/a' ? 'tagAGetStatus' : 'tagBGetStatus',
      ],
    });

    try {
      for (const [tag, resource] of [
        ['tag-a', 'tagAGetStatusResource'],
        ['tag-b', 'tagBGetStatusResource'],
      ] as const) {
        const service = await readGenerated(
          workspace,
          path.join(tag, `${tag}.service.ts`),
        );
        expect(service.match(/^  getStatus[<(]/gm)).toHaveLength(1);
        const resources = await readGenerated(
          workspace,
          path.join(tag, `${tag}.resource.ts`),
        );
        expect(resources).toContain(`export function ${resource}(`);
        expect(resources).not.toMatch(/export function getStatus\d*Resource\(/);
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('lets a transformer rename the method when it renames operationName', async () => {
    const workspace = await generateCollidingOutput(COLLIDING_METHOD_SPEC, {
      transformer: (verbOption: GeneratorVerbOptions) => ({
        ...verbOption,
        operationName: `${verbOption.operationName}V2`,
      }),
    });

    try {
      // The transformer renames both globally-reserved names; the class-local
      // method name must follow the rename, not keep its pre-transform
      // spelling.
      const tagAContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.service.ts'),
      );
      expect(tagAContent.match(/^  getStatusV2[<(]/gm)).toHaveLength(1);
      expect(tagBContent.match(/^  getStatus2V2[<(]/gm)).toHaveLength(1);
      expect(tagAContent.match(/^  getStatus[<(]/gm)).toBe(null);
      expect(tagBContent.match(/^  getStatus[<(]/gm)).toBe(null);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('lets an in-place transformer rename the method', async () => {
    // A transformer may mutate and return its argument: the rename guard
    // must compare against the pre-transform spelling, not the shared
    // object's current field.
    const workspace = await generateCollidingOutput(COLLIDING_METHOD_SPEC, {
      transformer: (verbOption: GeneratorVerbOptions) => {
        verbOption.operationName = `${verbOption.operationName}V2`;
        return verbOption;
      },
    });

    try {
      const tagAContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.service.ts'),
      );
      expect(tagAContent.match(/^  getStatusV2[<(]/gm)).toHaveLength(1);
      expect(tagBContent.match(/^  getStatus2V2[<(]/gm)).toHaveLength(1);
      expect(tagAContent.match(/^  getStatus[<(]/gm)).toBe(null);
      expect(tagBContent.match(/^  getStatus[<(]/gm)).toBe(null);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('reserves method names in the final transformed tag bucket', async () => {
    // Both operations must reserve their names in the transformed bucket.
    const workspace = await generateCollidingOutput(COLLIDING_METHOD_SPEC, {
      transformer: (verbOption: GeneratorVerbOptions) => ({
        ...verbOption,
        tags: ['Combined'],
      }),
    });

    try {
      const combinedContent = await readGenerated(
        workspace,
        path.join('combined', 'combined.service.ts'),
      );
      expect(combinedContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(combinedContent.match(/^  getStatus2[<(]/gm)).toHaveLength(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('avoids collisions between moved operations and destination-local names', async () => {
    const workspace = await generateCollidingOutput(
      {
        ...COLLIDING_METHOD_SPEC,
        paths: {
          '/a': { get: statusOperation(['TagA'], 'StatusResponse') },
          '/b': { get: statusOperation(['TagB'], 'SearchStatusResponse') },
          '/c': { get: statusOperation(['TagA'], 'StatusResponse') },
        },
      },
      {
        transformer: (operation: GeneratorVerbOptions) => {
          operation.tags = ['TagA'];
          return operation;
        },
      },
    );
    try {
      const content = await readGenerated(workspace, 'tag-a/tag-a.service.ts');
      expect(
        [...content.matchAll(/^  (getStatus\d*)[<(]/gm)].map((m) => m[1]),
      ).toEqual(['getStatus', 'getStatus2', 'getStatus3']);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps names valid when a transformer splits same-tag operations apart', async () => {
    // A reservation in the original bucket must not leave a phantom suffix
    // when the transformer moves the operation into a separate class.
    const workspace = await generateCollidingOutput(
      {
        ...COLLIDING_METHOD_SPEC,
        paths: {
          '/a': { get: statusOperation(['TagA'], 'StatusResponse') },
          '/b': { get: statusOperation(['TagA'], 'SearchStatusResponse') },
        },
      },
      {
        transformer: (verbOption: GeneratorVerbOptions) =>
          verbOption.route === '/b'
            ? { ...verbOption, tags: ['TagB'] }
            : verbOption,
      },
    );

    try {
      const tagAContent = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.service.ts'),
      );
      expect(tagAContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(tagBContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(tagBContent).not.toContain('NonNullable<StatusResponse>');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps the bare method name in plain tags mode', async () => {
    const workspace = await generateCollidingOutput(
      COLLIDING_METHOD_SPEC,
      {},
      {
        mode: 'tags',
      },
    );

    try {
      // One file per tag at the target root, one class each: both keep the
      // bare method name, call their own route, and emit their own alias.
      const tagAContent = await readGenerated(workspace, 'tag-a.ts');
      const tagBContent = await readGenerated(workspace, 'tag-b.ts');
      expect(tagAContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(tagBContent.match(/^  getStatus[<(]/gm)).toHaveLength(1);
      expect(tagAContent).toContain('`/a`');
      expect(tagBContent).toContain('`/b`');
      expect(tagAContent).toContain(
        'export type GetStatusClientResult = NonNullable<StatusResponse>',
      );
      expect(tagBContent).toContain(
        'export type GetStatus2ClientResult = NonNullable<SearchStatusResponse>',
      );
      expect(tagAContent).not.toContain('GetStatus2ClientResult');
      expect(tagBContent).not.toContain('NonNullable<StatusResponse>');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('renames a body parameter that shadows the class-local method name', async () => {
    // A request body schema named `Update` becomes the parameter `update`,
    // which shadows the bare class-local method. The shadow check runs
    // against the method name, so the parameter is renamed even though the
    // globally-reserved operationName (`update2`) never matched it.
    const workspace = await generateCollidingOutput(
      {
        openapi: '3.1.0',
        info: { title: 'Body shadow', version: '1.0.0' },
        paths: {
          '/a': { put: statusOperation(['TagA'], 'StatusResponse') },
          '/b': {
            put: {
              tags: ['TagB'],
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Update' },
                  },
                },
              },
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: {
                        $ref: '#/components/schemas/SearchStatusResponse',
                      },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            Update: {
              type: 'object',
              required: ['value'],
              properties: { value: { type: 'string' } },
            },
            ...STATUS_SPEC.components?.schemas,
          },
        },
      },
      { operationName: () => 'update' },
    );

    try {
      const tagBContent = await readGenerated(
        workspace,
        path.join('tag-b', 'tag-b.service.ts'),
      );
      expect(tagBContent.match(/^  update[<(]/gm)).toHaveLength(1);
      // The shadowing parameter is renamed out of the way...
      expect(tagBContent).toContain('updateBody: Update');
      expect(tagBContent).not.toContain('update: Update');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('renames a body parameter that shadows the suffixed method name', async () => {
    // Same-tag collision: the second method is only suffixed at final
    // reservation time, so a body parameter matching the suffixed spelling
    // (`update2` from schema `Update2`) must be re-checked after reservation.
    const workspace = await generateCollidingOutput(
      {
        openapi: '3.1.0',
        info: { title: 'Body shadow after suffix', version: '1.0.0' },
        paths: {
          '/a': { put: statusOperation(['TagA'], 'StatusResponse') },
          '/b': {
            put: {
              tags: ['TagA'],
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Update2' },
                  },
                },
              },
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: {
                        $ref: '#/components/schemas/SearchStatusResponse',
                      },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            Update2: {
              type: 'object',
              required: ['value'],
              properties: { value: { type: 'string' } },
            },
            ...STATUS_SPEC.components?.schemas,
          },
        },
      },
      { operationName: () => 'update' },
    );

    try {
      const content = await readGenerated(
        workspace,
        path.join('tag-a', 'tag-a.service.ts'),
      );
      expect(content.match(/^  update[<(]/gm)).toHaveLength(1);
      expect(content.match(/^  update2[<(]/gm)).toHaveLength(1);
      // The parameter shadowing the suffixed method is renamed out of the way.
      expect(content).toContain('update2Body: Update2');
      expect(content).not.toContain('update2: Update2');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps bare methods for a gateway-style tuple override without operationIds', async () => {
    // Real-world reproduction: an aggregated gateway spec with route-derived
    // ids only, where the tuple override strips the service segment from the
    // method and keeps it in the type base — giving every service the same
    // method name for its own `/…/<resource>` route.
    const taskOperation = (tags: string[], schema: string) => ({
      tags,
      responses: {
        '200': {
          description: 'ok',
          content: {
            'application/json': {
              schema: { $ref: `#/components/schemas/${schema}` },
            },
          },
        },
      },
    });

    const GATEWAY_TASKS_SPEC = (
      paths: OpenApiDocument['paths'],
    ): OpenApiDocument => ({
      openapi: '3.1.0',
      info: { title: 'Gateway', version: '1.0.0' },
      paths,
      components: {
        schemas: {
          TaskResponse: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string' } },
          },
          TaskListItem: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'string' } },
          },
        },
      },
    });

    const gatewayTupleOverride = (
      _operation: unknown,
      route: string,
      verb: string,
    ): [string, string] => {
      const segments = route.split('/').filter(Boolean);
      return [
        `${verb}${segments.slice(2).map(cap).join('')}`,
        `${verb}${segments.slice(1).map(cap).join('')}`,
      ];
    };

    const assertGatewayOutput = async (paths: OpenApiDocument['paths']) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: { target: GATEWAY_TASKS_SPEC(paths) },
            output: {
              target: './endpoints.ts',
              mode: 'tags-split',
              schemas: { path: './model' },
              client: 'angular',
              override: { operationName: gatewayTupleOverride },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);

        const catalogContent = await readGenerated(
          workspace,
          path.join('catalog', 'catalog.service.ts'),
        );
        const inventoryContent = await readGenerated(
          workspace,
          path.join('inventory', 'inventory.service.ts'),
        );
        // Identical bare method in both classes...
        expect(catalogContent.match(/^  getTasks[<(]/gm)).toHaveLength(1);
        expect(inventoryContent.match(/^  getTasks[<(]/gm)).toHaveLength(1);
        // ...each calling its own route with its own schema and alias.
        expect(catalogContent).toContain('`/api/catalog/tasks`');
        expect(inventoryContent).toContain('`/api/inventory/tasks`');
        expect(catalogContent).toContain(
          'export type GetCatalogTasksClientResult = NonNullable<TaskResponse>',
        );
        expect(inventoryContent).toContain(
          'export type GetInventoryTasksClientResult = NonNullable<TaskListItem>',
        );
        expect(catalogContent).not.toContain('GetInventoryTasksClientResult');
        expect(inventoryContent).not.toContain('GetCatalogTasksClientResult');
        expect(catalogContent).toMatch(
          /import type \{[^}]*\bTaskResponse\b[^}]*\}/,
        );
        expect(inventoryContent).toMatch(
          /import type \{[^}]*\bTaskListItem\b[^}]*\}/,
        );
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    };

    await assertGatewayOutput({
      '/api/catalog/tasks': { get: taskOperation(['Catalog'], 'TaskResponse') },
      '/api/inventory/tasks': {
        get: taskOperation(['Inventory'], 'TaskListItem'),
      },
    });
    // Stable under reversed path insertion order.
    await assertGatewayOutput({
      '/api/inventory/tasks': {
        get: taskOperation(['Inventory'], 'TaskListItem'),
      },
      '/api/catalog/tasks': { get: taskOperation(['Catalog'], 'TaskResponse') },
    });
  });
});

describe('generateSpec - workspace barrel idempotency (#3756)', () => {
  // Regression for #3756: the shared workspace barrel (`<workspace>/index.ts`)
  // is appended to once per project. The dedup used a single-quote literal
  // substring check, so an `afterAllFilesWrite` formatter flipping quotes
  // (single -> double) caused every export to be re-appended on each run.
  it('does not accumulate duplicate exports when a formatter changes quote style', async () => {
    const workspace = await createTempWorkspace();
    const barrel = path.join(workspace, 'gen', 'index.ts');

    const countExports = async () => {
      const content = await fs.promises.readFile(barrel, 'utf8');
      return (content.match(/export \*/g) ?? []).length;
    };

    try {
      const baseOptions = await normalizeOptions(
        {
          input: { target: ACTIVITY_SPEC },
          output: {
            workspace: './gen',
            target: './gen/api/base/endpoints.ts',
            schemas: './gen/api/base/model',
            client: 'axios',
          },
        },
        workspace,
      );
      const masterOptions = await normalizeOptions(
        {
          input: { target: MASTER_SPEC },
          output: {
            workspace: './gen',
            target: './gen/api/master/endpoints.ts',
            schemas: './gen/api/master/model',
            client: 'axios',
          },
        },
        workspace,
      );

      await generateSpec(workspace, baseOptions, 'base');
      await generateSpec(workspace, masterOptions, 'master');
      const afterCycle1 = await countExports();
      expect(afterCycle1).toBeGreaterThan(0);

      // Simulate prettier flipping single -> double quotes between runs.
      const flipped = (await fs.promises.readFile(barrel, 'utf8')).replace(
        /export \* from '([^']+)';/g,
        'export * from "$1";',
      );
      await fs.promises.writeFile(barrel, flipped);

      await generateSpec(workspace, baseOptions, 'base');
      await generateSpec(workspace, masterOptions, 'master');
      const afterCycle2 = await countExports();

      expect(afterCycle2).toBe(afterCycle1);

      const finalContent = await fs.promises.readFile(barrel, 'utf8');
      const specifiers = [
        ...finalContent.matchAll(/export \* from ['"]([^'"]+)['"]/g),
      ].map((m) => m[1]);
      expect(new Set(specifiers).size).toBe(specifiers.length);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('removes stale exports whose generated targets no longer exist', async () => {
    const workspace = await createTempWorkspace();
    const barrel = path.join(workspace, 'gen', 'index.ts');
    const baseDir = path.join(path.dirname(barrel), 'gen', 'api', 'base');
    const masterDir = path.join(path.dirname(barrel), 'gen', 'api', 'master');

    try {
      const baseOptions = await normalizeOptions(
        {
          input: { target: ACTIVITY_SPEC },
          output: {
            workspace: './gen',
            target: './gen/api/base/endpoints.ts',
            schemas: './gen/api/base/model',
            client: 'axios',
          },
        },
        workspace,
      );
      const masterOptions = await normalizeOptions(
        {
          input: { target: MASTER_SPEC },
          output: {
            workspace: './gen',
            target: './gen/api/master/endpoints.ts',
            schemas: './gen/api/master/model',
            client: 'axios',
          },
        },
        workspace,
      );

      await generateSpec(workspace, baseOptions, 'base');
      await generateSpec(workspace, masterOptions, 'master');

      const beforeRemoval = await fs.promises.readFile(barrel, 'utf8');
      expect(beforeRemoval).toContain('./gen/api/base/endpoints');
      expect(beforeRemoval).toContain('./gen/api/master/endpoints');

      await fs.promises.rm(masterDir, { recursive: true, force: true });
      await generateSpec(workspace, baseOptions, 'base');

      const afterRemoval = await fs.promises.readFile(barrel, 'utf8');
      expect(fs.existsSync(baseDir)).toBe(true);
      expect(fs.existsSync(masterDir)).toBe(false);
      expect(afterRemoval).toContain('./gen/api/base/endpoints');
      expect(afterRemoval).not.toContain('./gen/api/master/endpoints');
      expect(afterRemoval).not.toContain('./gen/api/master/model');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - workspaceExports (#2044)', () => {
  const readSpecifiers = async (barrel: string) =>
    [
      ...(await fs.promises.readFile(barrel, 'utf8')).matchAll(
        /export \* from ['"]([^'"]+)['"]/g,
      ),
    ].map((m) => m[1]);

  const buildOptions = (
    workspace: string,
    workspaceExports?: WorkspaceExportsFn,
  ) =>
    normalizeOptions(
      {
        input: { target: ACTIVITY_SPEC },
        output: {
          workspace: './gen',
          target: './endpoints.ts',
          schemas: './model',
          client: 'axios',
          workspaceExports,
        },
      },
      workspace,
    );

  it('filters generated exports and appends custom ones', async () => {
    const workspace = await createTempWorkspace();
    const barrel = path.join(workspace, 'gen', 'index.ts');

    try {
      await fs.promises.mkdir(path.dirname(barrel), { recursive: true });
      await fs.promises.writeFile(
        path.join(workspace, 'gen', 'custom.ts'),
        'export const custom = 1;\n',
      );

      const received: string[][] = [];
      await generateSpec(
        workspace,
        await buildOptions(workspace, (exports) => {
          received.push(exports);
          return [...exports.filter((e) => e !== './model'), './custom'];
        }),
        'default',
      );

      expect(received).toEqual([['./endpoints', './model']]);
      expect(await readSpecifiers(barrel)).toEqual(['./endpoints', './custom']);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('removes a filtered export left in the barrel by a previous run', async () => {
    const workspace = await createTempWorkspace();
    const barrel = path.join(workspace, 'gen', 'index.ts');

    try {
      await generateSpec(workspace, await buildOptions(workspace), 'default');
      expect(await readSpecifiers(barrel)).toEqual(['./endpoints', './model']);

      await generateSpec(
        workspace,
        await buildOptions(workspace, (exports) =>
          exports.filter((e) => e !== './model'),
        ),
        'default',
      );

      expect(fs.existsSync(path.join(workspace, 'gen', 'model'))).toBe(true);
      expect(await readSpecifiers(barrel)).toEqual(['./endpoints']);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('rejects a non-array return value', async () => {
    const workspace = await createTempWorkspace();

    try {
      await expect(
        generateSpec(
          workspace,
          await buildOptions(
            workspace,
            (() => './endpoints') as unknown as WorkspaceExportsFn,
          ),
          'default',
        ),
      ).rejects.toThrow('`output.workspaceExports` must return an array');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - faker schemas with tags-split MSW (#3747)', () => {
  it('emits valid enum factories without colliding with tag mock aggregates', async () => {
    const workspace = await createTempWorkspace();
    const schemasDir = path.join(workspace, 'types');
    const mswFile = path.join(workspace, 'sdk', 'pet', 'pet.msw.ts');

    const spec: OpenApiDocument = {
      openapi: '3.1.0',
      info: { title: 'Faker MSW collision', version: '1.0.0' },
      paths: {
        '/pets': {
          get: {
            operationId: 'listPets',
            tags: ['Pet'],
            responses: {
              '200': {
                description: 'A list of pets',
                content: {
                  'application/json': {
                    schema: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/Pet' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          PetStatus: {
            type: 'string',
            enum: ['available', 'pending', 'sold'],
          },
          Pet: {
            type: 'object',
            required: ['id', 'status'],
            properties: {
              id: { type: 'integer' },
              status: { $ref: '#/components/schemas/PetStatus' },
            },
          },
        },
      },
    };

    try {
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './sdk/index.ts',
            schemas: './types',
            mode: 'tags-split',
            client: 'react-query',
            httpClient: 'axios',
            mock: {
              indexMockFiles: true,
              generators: [
                { type: 'msw' },
                {
                  type: 'faker',
                  operationResponses: false,
                  schemas: true,
                },
              ],
            },
            override: { enumGenerationType: 'enum' },
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      const fakerSchemas = await fs.promises.readFile(
        path.join(schemasDir, 'index.faker.ts'),
        'utf8',
      );
      expect(fakerSchemas).toContain(
        "faker.helpers.arrayElement(['available','pending','sold'] as PetStatus[])",
      );
      expect(fakerSchemas).not.toContain("PetStatus['PetStatus']");

      const mswContent = await fs.promises.readFile(mswFile, 'utf8');
      expect(mswContent).toContain('getPetMock as getPetMockSchemaFactory');
      expect(mswContent).toContain('getPetMockSchemaFactory()');
      expect(mswContent).toContain('export const getPetMock = () => [');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

/** Every file below `dir`, as workspace-relative POSIX paths. */
const listFilesRecursively = async (dir: string): Promise<string[]> => {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(dir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join('/'),
    )
    .toSorted();
};

/**
 * Generates once into `workspace`. The output options that the clean tests
 * share are applied first, then `output` replaces the parts under test.
 */
const generateWithOutput = async (
  workspace: string,
  output: Partial<OutputOptions> = {},
  projectName?: string,
) => {
  if (projectName !== undefined) {
    setProjectName(projectName);
  }

  try {
    const options = await normalizeOptions(
      {
        input: { target: PETSTORE_SPEC },
        output: {
          target: './src/client/api.ts',
          mode: 'tags-split',
          client: 'fetch',
          clean: true,
          ...output,
        },
      },
      workspace,
    );

    await generateSpec(workspace, options, projectName);

    return options;
  } finally {
    if (projectName !== undefined) {
      setProjectName();
    }
  }
};

describe('generateSpec - MSW mock index with a custom title (#4432)', () => {
  it.each(['tags', 'tags-split'] as const)(
    're-exports the titled handler list in %s mode',
    async (mode) => {
      const workspace = await createTempWorkspace();

      try {
        await generateWithOutput(workspace, {
          mode,
          mock: { indexMockFiles: true, generators: [{ type: 'msw' }] },
          override: { title: (title) => `${title}Api` },
        });

        const handlers = await fs.promises.readFile(
          path.join(workspace, 'src/client/default/default.msw.ts'),
          'utf8',
        );
        expect(handlers).toContain('export const getDefaultApiMock = () => [');

        const index = await fs.promises.readFile(
          path.join(workspace, 'src/client/index.msw.ts'),
          'utf8',
        );
        expect(index).toBe(
          "export { getDefaultApiMock } from './default/default.msw'\n",
        );
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  const TWO_TAGS_SPEC: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Two tags', version: '1.0.0' },
    paths: {
      '/pets': {
        get: {
          operationId: 'listPets',
          tags: ['pets'],
          responses: { '204': { description: 'Listed' } },
        },
      },
      '/stores': {
        get: {
          operationId: 'listStores',
          tags: ['stores'],
          responses: { '204': { description: 'Listed' } },
        },
      },
    },
  };

  it.each(['tags', 'tags-split'] as const)(
    'rejects two tags whose titles give one handler list name before writing them in %s mode',
    async (mode) => {
      const workspace = await createTempWorkspace();

      try {
        const options = await normalizeOptions(
          {
            input: { target: TWO_TAGS_SPEC },
            output: {
              target: './src/client/api.ts',
              mode,
              client: 'fetch',
              mock: { indexMockFiles: true, generators: [{ type: 'msw' }] },
              override: { title: () => 'Shared' },
            },
          },
          workspace,
        );

        await expect(generateSpec(workspace, options)).rejects.toThrow(
          /for both tag 'pets' and tag 'stores'/,
        );
        const clientDir = path.join(workspace, 'src/client');
        const written = fs.existsSync(clientDir)
          ? fs.readdirSync(clientDir, { recursive: true }).map(String)
          : [];
        expect(written.filter((file) => /pets|stores/.test(file))).toEqual([]);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('generateSpec - clean prunes configured mock directories', () => {
  /** Mock directories that sit outside `target` and `schemas`. */
  const separateMockDirectories: Partial<OutputOptions> = {
    schemas: './src/models',
    mock: {
      indexMockFiles: true,
      generators: [
        { type: 'msw', path: './src/mocks/msw' },
        { type: 'faker', path: './src/mocks/faker' },
      ],
    },
  };

  /** A single shared mock directory, as `mock.path` alone configures it. */
  const sharedMockDirectory: Partial<OutputOptions> = {
    mock: { path: './src/mocks', generators: [{ type: 'msw' }] },
  };

  it('removes stale mock files from generator-specific mock paths', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, separateMockDirectories);

      // Files left over from a previous run, e.g. a tag removed from the spec.
      const staleMsw = path.join(workspace, 'src/mocks/msw/stale.msw.ts');
      const staleFaker = path.join(workspace, 'src/mocks/faker/stale.faker.ts');
      await outputFile(staleMsw, '// stale');
      await outputFile(staleFaker, '// stale');

      await generateWithOutput(workspace, separateMockDirectories);

      expect(fs.existsSync(staleMsw)).toBe(false);
      expect(fs.existsSync(staleFaker)).toBe(false);
      // The regenerated mocks are still there.
      expect(
        fs.existsSync(path.join(workspace, 'src/mocks/msw/index.msw.ts')),
      ).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('removes stale mock files from a shared mock path', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, sharedMockDirectory);

      const stale = path.join(workspace, 'src/mocks/stale.msw.ts');
      await outputFile(stale, '// stale');

      await generateWithOutput(workspace, sharedMockDirectory);

      expect(fs.existsSync(stale)).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('removes mock files written under a previous fileExtension', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, sharedMockDirectory);

      // A run before `fileExtension` changed from `.ts` to `.js` wrote these.
      const staleTs = path.join(workspace, 'src/mocks/pets.msw.ts');
      await outputFile(staleTs, '// stale');

      await generateWithOutput(workspace, {
        ...sharedMockDirectory,
        fileExtension: '.js',
      });

      expect(fs.existsSync(staleTs)).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('removes mock files of a type no longer configured', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, {
        mock: {
          path: './src/mocks',
          generators: [{ type: 'msw' }, { type: 'faker' }],
        },
      });
      const fakerFiles = (
        await listFilesRecursively(path.join(workspace, 'src/mocks'))
      ).filter((file) => file.endsWith('.faker.ts'));
      expect(fakerFiles.length).toBeGreaterThan(0);

      // Dropping the faker generator orphans everything it wrote. Deriving the
      // patterns from the configured generators alone would strand these.
      await generateWithOutput(workspace, sharedMockDirectory);

      const remaining = await listFilesRecursively(
        path.join(workspace, 'src/mocks'),
      );
      expect(remaining.filter((file) => file.endsWith('.faker.ts'))).toEqual(
        [],
      );
      expect(
        remaining.filter((file) => file.endsWith('.msw.ts')).length,
      ).toBeGreaterThan(0);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps hand-written files inside a mock directory', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, separateMockDirectories);

      // A configured mock directory is not Orval's to empty: the documented
      // example points it inside the application source tree, next to
      // hand-written MSW wiring.
      const handWritten = [
        path.join(workspace, 'src/mocks/msw/browser.ts'),
        path.join(workspace, 'src/mocks/msw/server.ts'),
        path.join(workspace, 'src/mocks/faker/fixtures/pets.json'),
      ];
      for (const file of handWritten) {
        await outputFile(file, '// keep');
      }

      await generateWithOutput(workspace, separateMockDirectories);

      for (const file of handWritten) {
        expect(fs.existsSync(file)).toBe(true);
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('does not apply extra clean patterns to a mock directory', async () => {
    const workspace = await createTempWorkspace();

    try {
      // `**/*` does not match dotfiles, so `**/.*` genuinely widens the
      // deletion set. It must reach the owned directories and stop at the mock
      // directories, or a configuration could delete hand-written files Orval
      // never wrote.
      const widened = { ...separateMockDirectories, clean: ['**/.*'] };
      await generateWithOutput(workspace, widened);

      const inMockDir = path.join(workspace, 'src/mocks/msw/.eslintrc.json');
      const inTargetDir = path.join(workspace, 'src/client/.eslintrc.json');
      await outputFile(inMockDir, '{}');
      await outputFile(inTargetDir, '{}');

      await generateWithOutput(workspace, widened);

      expect(fs.existsSync(inMockDir)).toBe(true);
      expect(fs.existsSync(inTargetDir)).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // Guards the clean patterns against the writers: they are derived from
  // `OutputMockType`, so anything a writer starts emitting into a configured
  // mock directory under a different name would be silently left behind.
  it.each(['single', 'split', 'tags', 'tags-split'] as const)(
    'writes only files the clean patterns match in %s mode',
    async (mode) => {
      const workspace = await createTempWorkspace();

      try {
        const options = await generateWithOutput(workspace, {
          schemas: './src/models',
          mode,
          clean: false,
          mock: {
            indexMockFiles: true,
            path: './src/mocks',
            generators: [{ type: 'msw' }, { type: 'faker' }],
          },
        });

        const emitted = await listFilesRecursively(
          path.join(workspace, 'src/mocks'),
        );
        const suffixes = Object.values(OutputMockType).map(
          (type) => `.${type}${options.output.fileExtension}`,
        );

        expect(emitted.length).toBeGreaterThan(0);
        expect(
          emitted.filter(
            (file) => !suffixes.some((suffix) => file.endsWith(suffix)),
          ),
        ).toEqual([]);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('generateSpec - clean prunes mock directories nested in owned ones', () => {
  /** The layout the `mock.path` documentation recommends. */
  const nestedInTarget: Partial<OutputOptions> = {
    target: './src/api/petstore.ts',
    mock: { path: './src/api/mocks', generators: [{ type: 'msw' }] },
  };

  it('keeps hand-written files in a mock directory below target', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, nestedInTarget);

      const handWritten = [
        path.join(workspace, 'src/api/mocks/browser.ts'),
        path.join(workspace, 'src/api/mocks/server.ts'),
        path.join(workspace, 'src/api/mocks/fixtures/pets.json'),
      ];
      for (const file of handWritten) {
        await outputFile(file, '// keep');
      }
      const stale = path.join(workspace, 'src/api/mocks/removed.msw.ts');
      await outputFile(stale, '// stale');

      await generateWithOutput(workspace, nestedInTarget);

      for (const file of handWritten) {
        expect(fs.existsSync(file)).toBe(true);
      }
      // The directory is still pruned of Orval's own output.
      expect(fs.existsSync(stale)).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps hand-written files in a mock directory below schemas', async () => {
    const workspace = await createTempWorkspace();

    try {
      const nestedInSchemas: Partial<OutputOptions> = {
        schemas: './src/models',
        mock: { path: './src/models/mocks', generators: [{ type: 'faker' }] },
      };
      await generateWithOutput(workspace, nestedInSchemas);

      const handWritten = path.join(workspace, 'src/models/mocks/fixtures.ts');
      await outputFile(handWritten, '// keep');
      const stale = path.join(workspace, 'src/models/mocks/removed.faker.ts');
      await outputFile(stale, '// stale');

      await generateWithOutput(workspace, nestedInSchemas);

      expect(fs.existsSync(handWritten)).toBe(true);
      expect(fs.existsSync(stale)).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('does not let extra clean patterns reach a nested mock directory', async () => {
    const workspace = await createTempWorkspace();

    try {
      const widened = { ...nestedInTarget, clean: ['**/.*'] };
      await generateWithOutput(workspace, widened);

      const inMockDir = path.join(workspace, 'src/api/mocks/.eslintrc.json');
      const inTargetDir = path.join(workspace, 'src/api/.eslintrc.json');
      await outputFile(inMockDir, '{}');
      await outputFile(inTargetDir, '{}');

      await generateWithOutput(workspace, widened);

      expect(fs.existsSync(inMockDir)).toBe(true);
      expect(fs.existsSync(inTargetDir)).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('protects the mock directory only, not a sibling with a longer name', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, nestedInTarget);

      const inMockDir = path.join(workspace, 'src/api/mocks/browser.ts');
      const inSiblingDir = path.join(workspace, 'src/api/mocks-extra/notes.ts');
      await outputFile(inMockDir, '// keep');
      await outputFile(inSiblingDir, '// wiped');

      await generateWithOutput(workspace, nestedInTarget);

      expect(fs.existsSync(inMockDir)).toBe(true);
      // `mocks-extra` is not the mock directory, so `target` owns it.
      expect(fs.existsSync(inSiblingDir)).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  // Regression: the nested-mock exclusion pattern is built by appending the
  // mock directory's path (relative to the owned directory) to `/**`. A mock
  // directory name that itself carries glob metacharacters — `[`/`]` open a
  // character class — must be escaped before it is embedded in that pattern,
  // or the negation silently fails to match the literal directory and the
  // owned-directory wipe deletes hand-written files inside it.
  it('keeps hand-written files in a mock directory whose name has glob metacharacters', async () => {
    const workspace = await createTempWorkspace();

    try {
      const nestedWithMetachars: Partial<OutputOptions> = {
        target: './src/api/petstore.ts',
        mock: {
          path: './src/api/mocks[legacy]',
          generators: [{ type: 'msw' }],
        },
      };

      await generateWithOutput(workspace, nestedWithMetachars);

      const handWritten = path.join(
        workspace,
        'src/api/mocks[legacy]/browser.ts',
      );
      await outputFile(handWritten, '// keep');
      const stale = path.join(
        workspace,
        'src/api/mocks[legacy]/removed.msw.ts',
      );
      await outputFile(stale, '// stale');

      await generateWithOutput(workspace, nestedWithMetachars);

      expect(fs.existsSync(handWritten)).toBe(true);
      expect(fs.existsSync(stale)).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - clean skips a symlinked mock directory', () => {
  // Regression: `followSymbolicLinks: false` only keeps the glob from
  // following a symlink found *below* the cleanup cwd — it does not validate
  // the cwd itself. If `mock.path` is a symlink, cleanup previously followed
  // it straight through to the link's target, which can sit outside the
  // workspace entirely. The fix lstats each mock root first and skips
  // cleaning it (with a warning) when it is a symbolic link.
  it('does not touch files in the target of a symlinked mock.path', async ({
    skip,
  }) => {
    const workspace = await createTempWorkspace();
    const outsideTarget = await createTempWorkspace();

    try {
      const outsideFile = path.join(outsideTarget, 'do-not-touch.ts');
      await outputFile(outsideFile, '// outside the workspace');

      const mockLink = path.join(workspace, 'src/mocks');
      await fs.promises.mkdir(path.dirname(mockLink), { recursive: true });
      try {
        // A junction, not a true symbolic link: Windows grants
        // `SeCreateSymbolicLinkPrivilege` only to elevated tokens or under
        // Developer Mode, but a junction needs no privilege. libuv reports any
        // reparse point as a symlink under lstat, so the guard under test sees
        // the same thing either way. Ignored on POSIX.
        await fs.promises.symlink(outsideTarget, mockLink, 'junction');
      } catch (error: unknown) {
        // Filesystems without reparse-point support (FAT32, some network mounts).
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'ENOTSUP') skip();
        else throw error;
      }

      // A stale-looking file already sitting in the symlink target, matching
      // the mock cleanup patterns, so a naive fix (just widening the glob
      // options) would still be caught by an assertion on file survival.
      const staleLookingFile = path.join(outsideTarget, 'stale.msw.ts');
      await outputFile(staleLookingFile, '// looks stale, is not ours');

      await generateWithOutput(workspace, {
        mock: { path: './src/mocks', generators: [{ type: 'msw' }] },
      });

      expect(fs.existsSync(outsideFile)).toBe(true);
      expect(fs.existsSync(staleLookingFile)).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(outsideTarget, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - reporter', () => {
  it('emits structured events through a spy reporter', async () => {
    const workspace = await createTempWorkspace();
    const info = vi.fn();
    const warn = vi.fn();

    try {
      await withReporter({ ...noopReporter, info, warn }, () =>
        generateWithOutput(workspace, {}, 'petstore'),
      );

      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({
          // oxlint-disable-next-line typescript/no-unsafe-assignment
          message: expect.stringContaining(
            `${styleText('green', 'petstore')} - Cleaning output folder`,
          ),
          packageName: 'orval',
          projectName: 'petstore',
        }),
      );
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({
          // oxlint-disable-next-line typescript/no-unsafe-assignment
          message: expect.stringContaining(
            `${styleText('green', 'petstore')} - ${createSuccessMessage('Petstore')}`,
          ),
          packageName: 'orval',
          projectName: 'petstore',
        }),
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('prints existing terminal output when consoleReporter is opted in', async () => {
    const workspace = await createTempWorkspace();
    // oxlint-disable-next-line eslint/no-empty-function
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await withReporter(consoleReporter, () =>
        generateWithOutput(workspace, {}, 'petstore'),
      );

      expect(consoleLog).toHaveBeenCalledWith(
        expect.stringContaining(
          `${styleText('green', 'petstore')} - Cleaning output folder`,
        ),
      );
      expect(consoleLog).toHaveBeenCalledWith(
        expect.stringContaining(createSuccessMessage('Petstore')),
      );
    } finally {
      consoleLog.mockRestore();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('includes the OpenAPI title when no project name is set', async () => {
    const workspace = await createTempWorkspace();
    const info = vi.fn();

    try {
      await withReporter({ ...noopReporter, info }, () =>
        generateWithOutput(workspace),
      );

      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({
          message: createSuccessMessage('Petstore'),
          packageName: 'orval',
          projectName: undefined,
        }),
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('suppresses info messages when log level is error', async () => {
    const workspace = await createTempWorkspace();
    const info = vi.fn();

    try {
      setLogLevel('error');

      await withReporter({ ...noopReporter, info }, () =>
        generateWithOutput(workspace, {}, 'petstore'),
      );

      expect(info).not.toHaveBeenCalled();
    } finally {
      setLogLevel('info');
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('reports a skipped symlink mock path as a structured warning', async ({
    skip,
  }) => {
    const workspace = await createTempWorkspace();
    const outsideTarget = await createTempWorkspace();
    const warn = vi.fn();

    try {
      const mockLink = path.join(workspace, 'src/mocks');
      await fs.promises.mkdir(path.dirname(mockLink), { recursive: true });
      try {
        await fs.promises.symlink(outsideTarget, mockLink, 'junction');
      } catch (error: unknown) {
        // oxlint-disable-next-line typescript/no-unnecessary-condition
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'ENOTSUP') skip();
        else throw error;
      }

      await withReporter({ ...noopReporter, warn }, () =>
        generateWithOutput(
          workspace,
          { mock: { path: './src/mocks', generators: [{ type: 'msw' }] } },
          'petstore',
        ),
      );

      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          // oxlint-disable-next-line typescript/no-unsafe-assignment
          message: expect.stringContaining('symbolic link'),
          packageName: 'orval',
          projectName: 'petstore',
        }),
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(outsideTarget, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - clean scopes to the configured schemas directory', () => {
  // `getFileInfo(...).dirname` collapses to the parent whenever the last
  // segment contains a dot, so a dotted schemas directory used to clean the
  // directory above the one the writers fill.
  const dottedSchemas: Partial<OutputOptions> = {
    mode: 'split',
    schemas: './src/api/petstore.schemas',
  };

  it('cleans the dotted schemas directory, not its parent', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, dottedSchemas);

      const mutator = path.join(
        workspace,
        'src/api/mutator/custom-instance.ts',
      );
      const stale = path.join(
        workspace,
        'src/api/petstore.schemas/removedModel.ts',
      );
      await outputFile(mutator, '// keep');
      await outputFile(stale, '// stale');

      await generateWithOutput(workspace, dottedSchemas);

      expect(fs.existsSync(mutator)).toBe(true);
      expect(fs.existsSync(stale)).toBe(false);
      expect(
        fs.existsSync(path.join(workspace, 'src/api/petstore.schemas')),
      ).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - single-file Zod schemas', () => {
  it.each([
    {
      variant: 'classic' as const,
      version: 3 as const,
      reusable: false,
      indexFiles: true,
    },
    {
      variant: 'classic' as const,
      version: 4 as const,
      reusable: false,
      indexFiles: false,
    },
    {
      variant: 'classic' as const,
      version: 4 as const,
      reusable: true,
      indexFiles: true,
    },
    {
      variant: 'mini' as const,
      version: 4 as const,
      reusable: true,
      indexFiles: false,
    },
  ])(
    'writes one schema module for $variant v$version, reusable=$reusable, indexFiles=$indexFiles',
    async ({ variant, version, reusable, indexFiles }) => {
      const workspace = await createTempWorkspace();
      const spec: OpenApiDocument = {
        ...PETSTORE_SPEC,
        paths: {
          '/pets': {
            post: {
              operationId: 'createPet',
              parameters: [
                { name: 'limit', in: 'query', schema: { type: 'integer' } },
              ],
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { pet: { $ref: '#/components/schemas/Pet' } },
                    },
                  },
                },
              },
              responses: {
                '200': {
                  description: 'OK',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/Pet' },
                    },
                  },
                },
              },
            },
          },
        },
      };
      try {
        const options = await normalizeOptions(
          {
            input: { target: spec },
            output: {
              target: './client.ts',
              client: 'react-query',
              httpClient: 'fetch',
              mode: 'single',
              indexFiles,
              schemas: { path: './model', type: 'zod', mode: 'single' },
              override: {
                zod: { variant, version, generateReusableSchemas: reusable },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        expect(await readdir(path.join(workspace, 'model'))).toEqual([
          'index.zod.ts',
        ]);
        const schemas = await fs.promises.readFile(
          path.join(workspace, 'model/index.zod.ts'),
          'utf8',
        );
        const client = await fs.promises.readFile(
          path.join(workspace, 'client.ts'),
          'utf8',
        );
        expect(schemas).toMatch(/export const Pet =/);
        expect(schemas).toMatch(/export type Pet = zod.input<typeof Pet>/);
        expect(schemas).toMatch(
          /export type PetOutput = zod.output<typeof Pet>/,
        );
        expect(schemas).toMatch(/export const CreatePetBody =/);
        expect(schemas).toMatch(/export const CreatePetParams =/);
        expect(schemas.match(/import \* as zod from/g)).toHaveLength(1);
        expect(schemas).not.toMatch(/from ['"]\.\//);
        expect(schemas).not.toContain('__REF_');
        expect(client).toContain("from './model/index.zod'");
        if (reusable) {
          expect(schemas.indexOf('export const Pet =')).toBeLessThan(
            schemas.indexOf('export const CreatePetBody ='),
          );
        }
        const before = schemas;
        await generateSpec(workspace, options);
        expect(
          await fs.promises.readFile(
            path.join(workspace, 'model/index.zod.ts'),
            'utf8',
          ),
        ).toBe(before);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('preserves recursive component references in one file', async () => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: {
            target: {
              openapi: '3.1.0',
              info: { title: 'Recursive', version: '1.0' },
              paths: {},
              components: {
                schemas: {
                  Tree: {
                    type: 'object',
                    properties: {
                      children: {
                        type: 'array',
                        items: { $ref: '#/components/schemas/Tree' },
                      },
                    },
                  },
                },
              },
            },
          },
          output: {
            target: './client.ts',
            client: 'fetch',
            schemas: { path: './model', type: 'zod', mode: 'single' },
            override: { zod: { version: 4, generateReusableSchemas: true } },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      expect(await readdir(path.join(workspace, 'model'))).toEqual([
        'index.zod.ts',
      ]);
      const content = await fs.promises.readFile(
        path.join(workspace, 'model/index.zod.ts'),
        'utf8',
      );
      expect(content).toContain('zod.lazy(() => Tree)');
      expect(content).not.toContain('__REF_');
      expect(content).not.toMatch(/from ['"]\.\//);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - artifact groups (#3832)', () => {
  const PETSTORE_WITH_TAG: OpenApiDocument = {
    ...PETSTORE_SPEC,
    paths: {
      '/pets': {
        get: { ...PETSTORE_SPEC.paths?.['/pets']?.get, tags: ['pets'] },
      },
    },
  };

  /** Every `from '...'` specifier in a generated file. */
  const readSpecifiers = async (file: string) => {
    const content = await fs.promises.readFile(file, 'utf8');
    return [...content.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
  };

  /** Writes the client, schemas, MSW and Faker groups to separate directories. */
  const generateGroups = async (
    workspace: string,
    {
      faker = {},
      schemas = { path: './gen/schemas' },
      spec = PETSTORE_WITH_TAG,
      output = {},
    }: {
      faker?: Partial<FakerMockOptions>;
      schemas?: OutputOptions['schemas'];
      spec?: OpenApiDocument;
      output?: Partial<OutputOptions>;
    } = {},
  ) => {
    const options = await normalizeOptions(
      {
        input: { target: spec },
        output: {
          target: './gen/angular',
          mode: 'tags-split',
          client: 'angular',
          indexFiles: true,
          schemas,
          mock: {
            indexMockFiles: true,
            generators: [
              { type: 'msw', path: './gen/msw' },
              {
                type: 'faker',
                path: './gen/faker',
                schemas: true,
                ...faker,
              },
            ],
          },
          ...output,
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
  };

  it('keeps every group barrel inside its own directory', async () => {
    const workspace = await createTempWorkspace();
    try {
      await generateGroups(workspace);

      // Each barrel may only point below its own directory, at its own kind
      // of file.
      const barrels = {
        'gen/angular/index.ts': /^\.\/pets\/pets\.service$/,
        'gen/schemas/index.ts': /^\.\/[^./]+$/,
        'gen/msw/index.msw.ts': /^\.\/pets\/pets\.msw$/,
        'gen/faker/index.faker.ts': /^\.\/pets\/pets\.faker$/,
      };
      for (const [barrel, allowed] of Object.entries(barrels)) {
        const specifiers = await readSpecifiers(path.join(workspace, barrel));
        expect(specifiers.length, barrel).toBeGreaterThan(0);
        for (const specifier of specifiers) {
          expect(specifier, barrel).toMatch(allowed);
        }
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('imports faker factories into MSW files through the faker importPath', async () => {
    const workspace = await createTempWorkspace();
    try {
      await generateGroups(workspace, {
        faker: { importPath: '@acme/mocks/faker' },
      });

      const specifiers = await readSpecifiers(
        path.join(workspace, 'gen/msw/pets/pets.msw.ts'),
      );
      expect(specifiers).toContain('@acme/mocks/faker');
      expect(specifiers.filter((s) => s.includes('faker/pets'))).toEqual([]);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('writes schema factories to the faker schemasPath instead of the schemas directory', async () => {
    const workspace = await createTempWorkspace();
    try {
      await generateGroups(workspace, {
        faker: { schemasPath: './gen/faker/schemas' },
      });

      expect(
        fs.existsSync(path.join(workspace, 'gen/schemas/index.faker.ts')),
      ).toBe(false);
      const factories = path.join(
        workspace,
        'gen/faker/schemas/index.faker.ts',
      );
      expect(await fs.promises.readFile(factories, 'utf8')).toContain(
        'export const getPetMock',
      );
      expect(await readSpecifiers(factories)).toEqual(
        expect.arrayContaining(['@faker-js/faker', '../../schemas']),
      );

      expect(
        await readSpecifiers(
          path.join(workspace, 'gen/faker/pets/pets.faker.ts'),
        ),
      ).toContain('../schemas/index.faker');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('re-exports the relocated schema factories from the faker barrel', async () => {
    const workspace = await createTempWorkspace();
    try {
      await generateGroups(workspace, {
        faker: { schemasPath: './gen/faker/schemas' },
      });

      const barrel = await fs.promises.readFile(
        path.join(workspace, 'gen/faker/index.faker.ts'),
        'utf8',
      );
      expect(barrel).toContain("export * from './pets/pets.faker'");
      expect(barrel).toMatch(
        /export \{[^}]*\bgetPetMock\b[^}]*\} from '\.\/schemas\/index\.faker'/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('leaves out schema factories whose names an operation mock already exports', async () => {
    const workspace = await createTempWorkspace();
    try {
      // `ListPetsResponse` gets the factory `getListPetsResponseMock`, the
      // same name as the `listPets` operation's response factory.
      const spec: OpenApiDocument = {
        ...PETSTORE_WITH_TAG,
        components: {
          schemas: {
            ...PETSTORE_WITH_TAG.components?.schemas,
            ListPetsResponse: {
              type: 'object',
              properties: { total: { type: 'integer' } },
            },
          },
        },
      };
      await generateGroups(workspace, {
        faker: { schemasPath: './gen/faker/schemas' },
        spec,
      });

      const barrel = await fs.promises.readFile(
        path.join(workspace, 'gen/faker/index.faker.ts'),
        'utf8',
      );
      const schemaExports = barrel
        .split('\n')
        .find((line) => line.includes("'./schemas/index.faker'"));
      expect(
        await fs.promises.readFile(
          path.join(workspace, 'gen/faker/schemas/index.faker.ts'),
          'utf8',
        ),
      ).toContain('export const getListPetsResponseMock');
      expect(schemaExports).toContain('getPetMock');
      expect(schemaExports).not.toContain('getListPetsResponseMock');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it.each([
    { form: 'object', schemas: { path: './gen/schemas' } },
    { form: 'string', schemas: './gen/schemas' },
  ])(
    'imports each schema file directly from the relocated factories file without index files ($form schemas)',
    async ({ schemas }) => {
      const workspace = await createTempWorkspace();
      try {
        await generateGroups(workspace, {
          faker: { schemasPath: './gen/faker/schemas' },
          schemas,
          output: { indexFiles: false },
        });

        expect(
          await readSpecifiers(
            path.join(workspace, 'gen/faker/schemas/index.faker.ts'),
          ),
        ).toContain('../../schemas/pet');
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('writes the faker barrel for a spec with schemas but no operations', async () => {
    const workspace = await createTempWorkspace();
    try {
      await generateGroups(workspace, {
        faker: { schemasPath: './gen/faker/schemas' },
        spec: { ...PETSTORE_WITH_TAG, paths: {} },
      });

      expect(
        await fs.promises.readFile(
          path.join(workspace, 'gen/faker/index.faker.ts'),
          'utf8',
        ),
      ).toContain("export { getPetMock } from './schemas/index.faker';");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('updates the schema factory re-export in an existing faker barrel', async () => {
    const workspace = await createTempWorkspace();
    try {
      const noOperations = { ...PETSTORE_WITH_TAG, paths: {} };
      await generateGroups(workspace, {
        faker: { schemasPath: './gen/faker/schemas' },
        spec: noOperations,
      });
      await generateGroups(workspace, {
        faker: { schemasPath: './gen/faker/schemas' },
        spec: {
          ...noOperations,
          components: {
            ...noOperations.components,
            schemas: {
              ...noOperations.components?.schemas,
              Owner: {
                type: 'object',
                properties: { name: { type: 'string' } },
              },
            },
          },
        },
      });

      const barrel = await fs.promises.readFile(
        path.join(workspace, 'gen/faker/index.faker.ts'),
        'utf8',
      );
      const reExports = barrel
        .split('\n')
        .filter((line) => line.includes("from './schemas/index.faker'"));
      expect(reExports).toHaveLength(1);
      expect(reExports[0]).toContain('getPetMock');
      expect(reExports[0]).toContain('getOwnerMock');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('keeps the full file extension out of the faker barrel specifier', async () => {
    const workspace = await createTempWorkspace();
    try {
      await generateGroups(workspace, {
        faker: { schemasPath: './gen/faker/schemas' },
        output: { fileExtension: '.generated.ts' },
      });

      const barrel = await fs.promises.readFile(
        path.join(workspace, 'gen/faker/index.faker.generated.ts'),
        'utf8',
      );
      expect(barrel).toContain("} from './schemas/index.faker.generated';");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('cleans stale factories from a schemasPath outside every other output directory', async () => {
    const workspace = await createTempWorkspace();
    try {
      const stale = path.join(workspace, 'fixtures/fakers/stale.faker.ts');
      const handWritten = path.join(workspace, 'fixtures/fakers/notes.ts');
      await outputFile(stale, '// stale');
      await outputFile(handWritten, '// keep');

      await generateGroups(workspace, {
        faker: { schemasPath: './fixtures/fakers' },
        output: { clean: true },
      });

      expect(fs.existsSync(stale)).toBe(false);
      expect(fs.existsSync(handWritten)).toBe(true);
      expect(
        fs.existsSync(path.join(workspace, 'fixtures/fakers/index.faker.ts')),
      ).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('imports schema types through schemas.importPath in the relocated factories file', async () => {
    const workspace = await createTempWorkspace();
    try {
      await generateGroups(workspace, {
        faker: { schemasPath: './gen/faker/schemas' },
        schemas: { path: './gen/schemas', importPath: '@acme/models' },
      });

      const factorySpecifiers = await readSpecifiers(
        path.join(workspace, 'gen/faker/schemas/index.faker.ts'),
      );
      expect(factorySpecifiers).toContain('@acme/models');
      expect(factorySpecifiers.filter((s) => s.startsWith('.'))).toEqual([]);

      const opSpecifiers = await readSpecifiers(
        path.join(workspace, 'gen/faker/pets/pets.faker.ts'),
      );
      expect(opSpecifiers).toContain('@acme/models');
      expect(opSpecifiers).toContain('../schemas/index.faker');
      expect(opSpecifiers).not.toContain('@acme/models/index.faker');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - colliding operation names (#2685)', () => {
  const putOperation = (
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    tags: ['things'],
    responses: {
      '200': {
        description: 'ok',
        content: { 'application/json': { schema: { type: 'string' } } },
      },
    },
    ...extra,
  });

  const generateEndpoints = async (
    spec: OpenApiDocument,
    override: Record<string, unknown>,
  ) => {
    const workspace = await createTempWorkspace();

    try {
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './endpoints.ts',
            schemas: './model',
            client: 'fetch',
            override,
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      return await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf-8',
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  };

  const exportedNames = (content: string, pattern: RegExp) =>
    [...content.matchAll(pattern)].map((match) => match[1]);

  it('disambiguates operations that resolve to the same name', async () => {
    const content = await generateEndpoints(
      {
        openapi: '3.1.0',
        info: { title: 'Colliding', version: '1.0.0' },
        paths: {
          '/a': { put: putOperation() },
          '/b': { put: putOperation() },
        },
      } as OpenApiDocument,
      { operationName: () => 'update' },
    );

    // Two operations resolving to `update` must not both emit `export const
    // update` / `updateResponse` — that is a TS2451/TS2300 in the generated
    // file. The second one takes a numeric suffix, like component names do.
    const declarations = exportedNames(
      content,
      /^export const (update\w*) = async/gm,
    );
    expect(declarations).toEqual(['update', 'update2']);

    const responseTypes = exportedNames(
      content,
      /^export type (update\d*Response) =/gm,
    );
    expect(responseTypes).toEqual(['updateResponse', 'update2Response']);
  });

  it('keeps an operation name override off the date structuralSharing helper (#4644)', async () => {
    const content = await generateEndpoints(
      {
        openapi: '3.1.0',
        info: { title: 'Colliding', version: '1.0.0' },
        paths: { '/a': { put: putOperation() } },
      } as OpenApiDocument,
      { operationName: () => '$dateAwareStructuralSharing' },
    );

    expect(exportedNames(content, /^export const (\$\w+) = async/gm)).toEqual([
      '$dateAwareStructuralSharing2',
    ]);
  });

  it('does not let a dropped deprecated operation rename an active one', async () => {
    const content = await generateEndpoints(
      {
        openapi: '3.1.0',
        info: { title: 'Colliding', version: '1.0.0' },
        paths: {
          '/a': { put: putOperation({ deprecated: true }) },
          '/b': { put: putOperation() },
        },
      } as OpenApiDocument,
      { operationName: () => 'update', useDeprecatedOperations: false },
    );

    expect(
      exportedNames(content, /^export const (update\w*) = async/gm),
    ).toEqual(['update']);
  });

  it('reserves the names emitted by content-type variants', async () => {
    const content = await generateEndpoints(
      {
        openapi: '3.1.0',
        info: { title: 'Colliding', version: '1.0.0' },
        paths: {
          '/a': {
            put: putOperation({
              operationId: 'update',
              requestBody: {
                content: {
                  'application/json': { schema: { type: 'object' } },
                  'multipart/form-data': { schema: { type: 'object' } },
                },
              },
            }),
          },
          '/b': { put: putOperation({ operationId: 'updateWithJson' }) },
        },
      } as OpenApiDocument,
      { splitByContentType: true },
    );

    const declarations = exportedNames(
      content,
      /^export const (update\w*) = async/gm,
    );
    expect(new Set(declarations).size).toBe(declarations.length);
    expect(declarations).toContain('updateWithJson');
    expect(declarations).toContain('updateWithJson2');
  });
});

describe('generateSpec - content-type overrides on operations and tags (#4988)', () => {
  const uploadOperation = (tag: string) => ({
    tags: [tag],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object' as const,
            properties: { name: { type: 'string' as const } },
          },
        },
        'multipart/form-data': {
          schema: {
            type: 'object' as const,
            properties: {
              file: { type: 'string' as const, format: 'binary' },
            },
          },
        },
      },
    },
    responses: { '204': { description: 'ok' } },
  });

  const generateEndpoints = async (override: OverrideOutput) => {
    const workspace = await createTempWorkspace();

    try {
      const spec: OpenApiDocument = {
        openapi: '3.1.0',
        info: { title: 'Uploads', version: '1.0.0' },
        paths: {
          '/pets': {
            post: { operationId: 'createPet', ...uploadOperation('pets') },
          },
          '/photos': {
            post: { operationId: 'uploadPhoto', ...uploadOperation('photos') },
          },
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './endpoints.ts',
            schemas: './model',
            client: 'fetch',
            override,
          },
        },
        workspace,
      );

      await generateSpec(workspace, options);

      return await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf-8',
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  };

  it('accepts both options on operation and tag overrides', async () => {
    const content = await generateEndpoints({
      operations: {
        uploadPhoto: {
          splitByContentType: true,
          contentType: {
            include: ['application/json', 'multipart/form-data'],
          },
        },
      },
      tags: {
        pets: {
          contentType: { include: ['application/json'] },
          splitByContentType: false,
        },
      },
    });

    const declarations = [
      ...content.matchAll(
        /^export const (createPet\w*|uploadPhoto\w*) = async/gm,
      ),
    ].map(([, name]) => name);

    expect(declarations).toEqual([
      'createPet',
      'uploadPhotoWithJson',
      'uploadPhotoWithFormData',
    ]);

    const createPetStart = content.indexOf('export const createPet =');
    const createPetEnd = content.indexOf(
      'export const uploadPhotoWithJson =',
      createPetStart,
    );
    const createPet = content.slice(createPetStart, createPetEnd);
    expect(createPet).toMatch(
      /export const createPet = async \(createPetBodyOne\?: CreatePetBodyOne/,
    );
    expect(createPet).toContain('jsonRequestOptions');
    expect(createPet).not.toContain('new FormData()');
  });
});

describe('generateSpec - infinite helpers colliding with an operation (#4828)', () => {
  const getOperation = (
    operationId: string,
    {
      param = 'cursor',
      tag = 'pets',
      contentType = 'application/json',
    }: { param?: string; tag?: string; contentType?: string } = {},
  ) => ({
    get: {
      operationId,
      tags: [tag],
      parameters: [{ name: param, in: 'query', schema: { type: 'string' } }],
      responses: {
        '200': {
          description: 'ok',
          content: { [contentType]: { schema: { type: 'object' } } },
        },
      },
    },
  });

  const generateFiles = async (
    paths: Record<string, unknown>,
    output: Partial<OutputOptions>,
  ) => {
    const workspace = await createTempWorkspace();

    try {
      await outputFile(
        path.join(workspace, 'query-key.ts'),
        'export const createQueryKey = (props: object) => [props];\n',
      );
      const options = await normalizeOptions(
        {
          input: {
            target: {
              openapi: '3.1.0',
              info: { title: 'Pets', version: '1.0.0' },
              paths,
            } as OpenApiDocument,
          },
          output: {
            target: './endpoints.ts',
            override: {
              query: {
                version: 5,
                useQuery: true,
                useInfinite: true,
                useInfiniteQueryParam: 'cursor',
              },
              swr: { useInfinite: true },
            },
            ...output,
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);

      const files = await listFilesRecursively(workspace);
      return await Promise.all(
        files.map((file) =>
          fs.promises.readFile(path.join(workspace, file), 'utf8'),
        ),
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  };

  // Overload signatures repeat a name on purpose, so only bodies are counted.
  const duplicateHooks = (content: string) => {
    const names = [
      ...content.matchAll(
        /^export (?:const|type) (\w+)|^export function (\w+Options)\b/gm,
      ),
    ].map((match) => match[1] || match[2]);
    return names.filter((name, index) => names.indexOf(name) !== index);
  };
  const requestFunctions = (contents: string[]) =>
    contents
      .flatMap((content) => [
        ...content.matchAll(/^export const (listPets\w*) = /gm),
      ])
      .map(([, name]) => name)
      .toSorted();

  const clients = ['react-query', 'vue-query', 'swr', 'pinia-colada'] as const;
  const orders = [
    ['listPets', 'listPetsInfinite'],
    ['listPetsInfinite', 'listPets'],
  ];

  it.each(
    clients.flatMap((client) => orders.map((order) => ({ client, order }))),
  )(
    'renames the operation, not the helpers, with $client and $order',
    async ({ client, order }) => {
      const contents = await generateFiles(
        Object.fromEntries(
          order.map((name) => [`/${name}`, getOperation(name)]),
        ),
        { client, httpClient: 'fetch' },
      );
      const content = contents.join('\n');

      expect(requestFunctions(contents)).toEqual([
        'listPets',
        'listPetsInfinite2',
      ]);
      expect(duplicateHooks(content)).toEqual([]);
      expect(content).toMatch(
        /export (?:const|function) useListPetsInfinite\b/,
      );
      expect(content).toMatch(
        /export (?:const|function) useListPetsInfinite2\b/,
      );
      // The renamed operation keeps requesting its own route.
      expect(content).toMatch(
        /getListPetsInfinite2Url = (?:(?!^export )[\s\S])*?`\/listPetsInfinite[`?]/m,
      );
    },
  );

  it.each(clients)(
    'renames a mutation that shares the hook name with %s',
    async (client) => {
      const { get } = getOperation('listPetsInfinite');
      const contents = await generateFiles(
        { '/pets': getOperation('listPets'), '/search': { post: get } },
        { client },
      );

      expect(requestFunctions(contents)).toEqual([
        'listPets',
        'listPetsInfinite2',
      ]);
    },
  );

  it.each(['react-query', 'pinia-colada'] as const)(
    'keeps the names when %s generates no infinite helpers for the operation',
    async (client) => {
      const contents = await generateFiles(
        {
          '/pets': getOperation('listPets', { param: 'limit' }),
          '/infinite': getOperation('listPetsInfinite'),
        },
        { client },
      );

      expect(requestFunctions(contents)).toEqual([
        'listPets',
        'listPetsInfinite',
      ]);
    },
  );

  it.each(['react-query', 'swr'] as const)(
    'keeps the name of a streaming operation without hooks with %s',
    async (client) => {
      const contents = await generateFiles(
        {
          '/pets': getOperation('listPets'),
          '/infinite': getOperation('listPetsInfinite', {
            contentType: 'text/event-stream',
          }),
        },
        { client, httpClient: 'fetch' },
      );

      expect(requestFunctions(contents)).toEqual([
        'listPets',
        'listPetsInfinite',
      ]);
    },
  );

  it.each(['tags', 'tags-split'] as const)(
    'only compares operations of the same file in %s mode',
    async (mode) => {
      const generate = (tag: string) =>
        generateFiles(
          {
            '/pets': getOperation('listPets'),
            '/infinite': getOperation('listPetsInfinite', { tag }),
          },
          { client: 'react-query', mode },
        );

      expect(requestFunctions(await generate('other'))).toContain(
        'listPetsInfinite',
      );
      expect(requestFunctions(await generate('pets'))).toContain(
        'listPetsInfinite2',
      );
    },
  );

  it.each([
    ['listPets', 'listPetsInfinite', 'listPetsInfinite2'],
    ['listPetsInfinite2', 'listPetsInfinite', 'listPets'],
  ])(
    'leaves an operation that already has the suffix alone (%s, %s, %s)',
    async (...order) => {
      for (const tag of ['pets', 'other']) {
        const contents = await generateFiles(
          Object.fromEntries(
            order.map((name) => [
              `/${name}`,
              getOperation(name, {
                tag: name === 'listPetsInfinite2' ? tag : 'pets',
              }),
            ]),
          ),
          { client: 'react-query', httpClient: 'fetch', mode: 'tags' },
        );

        expect(requestFunctions(contents)).toEqual([
          'listPets',
          'listPetsInfinite2',
          'listPetsInfinite3',
        ]);
        expect(contents.join('\n')).toMatch(
          /getListPetsInfinite2Url = (?:(?!^export )[\s\S])*?`\/listPetsInfinite2[`?]/m,
        );
      }
    },
  );

  it('keeps the names of a schemas-only output', async () => {
    const contents = await generateFiles(
      {
        '/pets': getOperation('listPets'),
        '/infinite': getOperation('listPetsInfinite'),
      },
      { client: 'react-query', target: undefined, schemas: './model' },
    );

    expect(contents.join('\n')).toContain('type ListPetsInfiniteParams');
    expect(contents.join('\n')).not.toMatch(/ListPetsInfinite2(?!00)/);
  });

  it.each([
    { client: 'pinia-colada', verb: 'get' },
    { client: 'react-query', verb: 'post' },
    { client: 'swr', verb: 'post' },
  ] as const)(
    'keeps a type name that no infinite type of $client uses ($verb)',
    async ({ client, verb }) => {
      const contents = await generateFiles(
        {
          '/pets': getOperation('listPets'),
          '/search': { [verb]: getOperation('searchPets').get },
        },
        {
          client,
          override: {
            query: { useInfinite: true, useInfiniteQueryParam: 'cursor' },
            swr: { useInfinite: true },
            operations: {
              listPets: { operationName: () => ['listPets', 'pets'] },
              searchPets: {
                operationName: () => ['searchPets', 'petsInfinite'],
              },
            },
          },
        },
      );

      expect(contents.join('\n')).toContain('type PetsInfiniteParams');
      expect(contents.join('\n')).not.toMatch(/PetsInfinite2(?!00)/);
    },
  );

  const cursorQuery = { version: 5, useInfiniteQueryParam: 'cursor' } as const;

  it('keeps the names when only infinite queries are generated', async () => {
    const contents = await generateFiles(
      {
        '/pets': getOperation('listPets'),
        '/infinite': getOperation('listPetsInfinite'),
      },
      {
        client: 'react-query',
        override: {
          query: { ...cursorQuery, useQuery: false, useInfinite: true },
        },
      },
    );

    // `useListPetsInfinite` and `useListPetsInfiniteInfinite`.
    expect(requestFunctions(contents)).toEqual([
      'listPets',
      'listPetsInfinite',
    ]);
    expect(duplicateHooks(contents.join('\n'))).toEqual([]);
  });

  it('renames an operation that shares a name with a suspense infinite helper', async () => {
    const contents = await generateFiles(
      {
        '/pets': getOperation('listPets'),
        '/infinite': getOperation('listPetsSuspenseInfinite'),
      },
      {
        client: 'react-query',
        override: {
          query: {
            ...cursorQuery,
            useQuery: true,
            useSuspenseInfiniteQuery: true,
          },
        },
      },
    );

    expect(requestFunctions(contents)).toEqual([
      'listPets',
      'listPetsSuspenseInfinite2',
    ]);
    expect(duplicateHooks(contents.join('\n'))).toEqual([]);
  });

  it('skips a suffix that only differs in case from an existing name', async () => {
    const contents = await generateFiles(
      {
        '/pets': getOperation('listPets'),
        '/infinite': getOperation('listPetsInfinite'),
        '/other': getOperation('other'),
      },
      {
        client: 'react-query',
        override: {
          query: { ...cursorQuery, useQuery: true, useInfinite: true },
          operations: { other: { operationName: () => 'ListPetsInfinite2' } },
        },
      },
    );

    expect(requestFunctions(contents)).toEqual([
      'listPets',
      'listPetsInfinite3',
    ]);
    expect(contents.join('\n')).toContain('export const ListPetsInfinite2 = ');
    expect(duplicateHooks(contents.join('\n'))).toEqual([]);
  });

  it('renames a content-type variant', async () => {
    const { get } = getOperation('listPets');
    const contents = await generateFiles(
      {
        '/pets': getOperation('listPetsWith'),
        '/search': {
          post: {
            ...get,
            requestBody: {
              content: {
                'application/json': { schema: { type: 'object' } },
                'application/infinite': { schema: { type: 'object' } },
              },
            },
          },
        },
      },
      {
        client: 'react-query',
        override: {
          splitByContentType: true,
          query: { ...cursorQuery, useQuery: true, useInfinite: true },
        },
      },
    );

    expect(requestFunctions(contents)).toContain('listPetsWithInfinite2');
    expect(requestFunctions(contents)).not.toContain('listPetsWithInfinite');
  });

  it.each([
    { keys: 'no key functions', shouldExportKeys: false, suffix: '' },
    { keys: 'key functions', shouldExportKeys: true, suffix: '2' },
  ])(
    'compares query keys only if they are emitted ($keys with a mutator)',
    async ({ shouldExportKeys, suffix }) => {
      const contents = await generateFiles(
        {
          '/pets': getOperation('listPets'),
          '/infinite': getOperation('listPetsInfinite'),
        },
        {
          client: 'react-query',
          override: {
            query: {
              ...cursorQuery,
              useQuery: false,
              useInfinite: true,
              shouldExportKeys,
              queryKey: { path: './query-key.ts', name: 'createQueryKey' },
            },
            operations: {
              listPetsInfinite: {
                query: { useInfinite: false, useSuspenseQuery: true },
              },
            },
          },
        },
      );

      expect(contents.join('\n')).toContain('createQueryKey({ params }');
      expect(requestFunctions(contents)).toEqual([
        'listPets',
        `listPetsInfinite${suffix}`,
      ]);
      expect(duplicateHooks(contents.join('\n'))).toEqual([]);
    },
  );

  it.each([
    {
      kind: 'operation',
      forced: { operationName: 'listPetsInfinite' },
      message: "The operation name 'listPetsInfinite'",
    },
    {
      kind: 'type',
      forced: { typeName: 'listPetsInfinite' },
      message: "The type name 'listPetsInfinite'",
    },
  ])(
    'stops and warns when a transformer forces a colliding $kind name',
    async ({ forced, message }) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      try {
        const contents = await generateFiles(
          {
            '/pets': getOperation('listPets'),
            '/infinite': getOperation('listPetsAll'),
          },
          {
            client: 'react-query',
            override: {
              query: { ...cursorQuery, useQuery: true, useInfinite: true },
              operations: {
                listPetsAll: {
                  transformer: (verb) => ({ ...verb, ...forced }),
                },
              },
            },
          },
        );

        expect(requestFunctions(contents)).toEqual([
          'listPets',
          forced.operationName ?? 'listPetsAll',
        ]);
        const warnings = warn.mock.calls.map(([text]) => String(text));
        expect(
          warnings.filter((text) => text.includes('infinite query helpers')),
        ).toEqual([expect.stringContaining(message)]);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('asks a stateful operationName callback once per operation', async () => {
    const seen = new Set<string>();
    const contents = await generateFiles(
      {
        '/pets': getOperation('listPets'),
        '/infinite': getOperation('listPetsInfinite'),
      },
      {
        client: 'react-query',
        override: {
          query: { ...cursorQuery, useQuery: true, useInfinite: true },
          operationName: ({ operationId = '' }) => {
            const name = seen.has(operationId)
              ? `${operationId}Again`
              : operationId;
            seen.add(operationId);
            return name;
          },
        },
      },
    );

    expect(requestFunctions(contents)).toEqual([
      'listPets',
      'listPetsInfinite2',
    ]);
  });

  it('does not warn about a collision that it resolves', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      await generateFiles(
        {
          '/pets': getOperation('listPets'),
          '/infinite': getOperation('listPetsInfinite'),
        },
        { client: 'react-query' },
      );
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining('infinite query helpers'),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('generateSpec - outdated check', () => {
  const checkOutdated = async (
    workspace: string,
    output?: Partial<OutputOptions>,
  ) => {
    const check = createGeneratedFileCheck();
    await withGeneratedFileCheck(check, () =>
      generateWithOutput(workspace, output),
    );
    return collectOutdatedGeneratedFiles(check);
  };

  it('reports nothing for a fresh formatted generation and writes nothing', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace, { formatter: 'prettier' });
      const files = (await listFilesRecursively(workspace)).map((file) =>
        path.join(workspace, file),
      );
      const past = new Date('2020-01-01T00:00:00.000Z');
      await Promise.all(
        files.map((file) => fs.promises.utimes(file, past, past)),
      );

      expect(await checkOutdated(workspace, { formatter: 'prettier' })).toEqual(
        [],
      );
      const mtimes = await Promise.all(
        files.map(async (file) => (await fs.promises.stat(file)).mtimeMs),
      );
      expect(mtimes).toEqual(files.map(() => past.getTime()));
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('reports changed, missing and obsolete files and leaves them as they are', async () => {
    const workspace = await createTempWorkspace();

    try {
      await generateWithOutput(workspace);
      const [changed, removed] = (await listFilesRecursively(workspace)).map(
        (file) => path.join(workspace, file),
      );
      const stale = path.join(workspace, 'src/client/stale.ts');
      await fs.promises.appendFile(changed, '// edited\n');
      await rm(removed);
      await outputFile(stale, '// stale');

      expect(await checkOutdated(workspace)).toEqual([
        { path: changed, status: 'outdated' },
        { path: removed, status: 'missing' },
        { path: stale, status: 'obsolete' },
      ]);
      expect(await fs.promises.readFile(changed, 'utf8')).toMatch(
        /\/\/ edited\n$/,
      );
      expect(fs.existsSync(removed)).toBe(false);
      expect(fs.existsSync(stale)).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it.each([undefined, 'biome', 'oxfmt'] as const)(
    'refuses a project whose hook would change the files (formatter: %s)',
    async (formatter) => {
      const workspace = await createTempWorkspace();

      try {
        const options = await normalizeOptions(
          {
            input: { target: PETSTORE_SPEC },
            output: { target: './api.ts', formatter },
            hooks: { afterAllFilesWrite: 'echo' },
          },
          workspace,
        );

        await expect(
          withGeneratedFileCheck(createGeneratedFileCheck(), () =>
            generateSpec(workspace, options),
          ),
        ).rejects.toThrow(/hooks\.afterAllFilesWrite/);
        expect(await listFilesRecursively(workspace)).toEqual([]);
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

/** Every file below `dir` with its content, keyed by workspace-relative path. */
const readFilesRecursively = async (
  dir: string,
): Promise<Record<string, string>> => {
  const files = await listFilesRecursively(dir);
  const contents = await Promise.all(
    files.map((file) => fs.promises.readFile(path.join(dir, file), 'utf8')),
  );

  return Object.fromEntries(
    files.map((file, index) => [file, contents[index]]),
  );
};

describe('generateSpec - clean keeps the previous output when the spec fails', () => {
  it('leaves generated files in place if the spec cannot be parsed', async () => {
    const workspace = await createTempWorkspace();
    const specDir = await createTempWorkspace();

    try {
      const options = await generateWithOutput(workspace);
      const before = await readFilesRecursively(workspace);
      expect(Object.keys(before).length).toBeGreaterThan(0);

      // A spec truncated mid-write, as `--watch` can read it.
      const specFile = path.join(specDir, 'openapi.json');
      await outputFile(specFile, '{"openapi": "3.1.0", "info": {');
      const fileOptions = {
        ...options,
        input: { ...options.input, target: specFile },
      };

      await expect(generateSpec(workspace, fileOptions)).rejects.toThrow();
      expect(await readFilesRecursively(workspace)).toEqual(before);

      // Once the spec is complete again, the next run regenerates normally.
      await outputFile(specFile, JSON.stringify(PETSTORE_SPEC));
      await generateSpec(workspace, fileOptions);
      expect(Object.keys(await readFilesRecursively(workspace))).toEqual(
        Object.keys(before),
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(specDir, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - formatType form content without encode', () => {
  const formContent = {
    'multipart/form-data': {
      schema: {
        type: 'object',
        properties: { startsAt: { type: 'string', format: 'date-time' } },
      },
    },
  } satisfies OpenApiRequestBodyObject['content'];

  const generateForm = async (
    client: 'fetch' | 'zod',
    formIn: 'requestBody' | 'response',
  ) => {
    const workspace = await createTempWorkspace();
    try {
      const options = await normalizeOptions(
        {
          input: {
            target: {
              openapi: '3.1.0',
              info: { title: 'Events', version: '1.0.0' },
              paths: {
                '/events': {
                  post: {
                    operationId: 'createEvent',
                    ...(formIn === 'requestBody'
                      ? {
                          requestBody: { required: true, content: formContent },
                        }
                      : {}),
                    responses: {
                      '200': {
                        description: 'OK',
                        ...(formIn === 'response'
                          ? { content: formContent }
                          : {}),
                      },
                    },
                  },
                },
              },
            },
          },
          output: {
            target: './endpoints.ts',
            client,
            override: {
              formatType: { 'date-time': { type: 'Dayjs', decode: 'dayjs' } },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      return await fs.promises.readFile(
        path.join(workspace, 'endpoints.ts'),
        'utf8',
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  };

  it('generates a zod client for a form body', async () => {
    expect(await generateForm('zod', 'requestBody')).toContain(
      'export const CreateEventBody',
    );
  });

  it('generates a client for a form response', async () => {
    expect(await generateForm('fetch', 'response')).toContain(
      'export const createEvent',
    );
  });

  it('warns a client that builds the form body and sends it through String()', async () => {
    const warn = vi.fn();
    const content = await withReporter({ ...noopReporter, warn }, () =>
      generateForm('fetch', 'requestBody'),
    );

    expect(content).toContain('String(createEventBody.startsAt)');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        // oxlint-disable-next-line typescript/no-unsafe-assignment
        message: expect.stringContaining(
          'override.formatType.date-time (Dayjs): operation `createEvent`, form field `startsAt` has no `encode` and is sent through `String()`',
        ),
      }),
    );
  });
});

describe('generateSpec - formatType built-in Date decode and encode', () => {
  it.each([
    {
      mode: 'single' as const,
      clientFile: 'endpoints.ts',
      modelFile: 'endpoints.ts',
    },
    {
      mode: 'split' as const,
      clientFile: 'endpoints.ts',
      modelFile: 'endpoints.schemas.ts',
    },
    {
      mode: 'tags' as const,
      clientFile: 'users.ts',
      modelFile: 'endpoints.schemas.ts',
    },
  ])(
    'emits decodeImport and encodeImport while keeping Date model type in $mode mode',
    async ({ mode, clientFile, modelFile }) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: {
              target: {
                openapi: '3.1.0',
                info: { title: 'Users API', version: '1.0.0' },
                paths: {
                  '/users': {
                    post: {
                      tags: ['users'],
                      operationId: 'createUser',
                      requestBody: {
                        required: true,
                        content: {
                          'application/json': {
                            schema: { $ref: '#/components/schemas/User' },
                          },
                        },
                      },
                      responses: {
                        '200': {
                          description: 'ok',
                          content: {
                            'application/json': {
                              schema: { $ref: '#/components/schemas/User' },
                            },
                          },
                        },
                      },
                    },
                  },
                },
                components: {
                  schemas: {
                    User: {
                      type: 'object',
                      required: ['createdAt'],
                      properties: {
                        createdAt: { type: 'string', format: 'date-time' },
                      },
                    },
                  },
                },
              },
            },
            output: {
              target: './endpoints.ts',
              mode,
              client: 'fetch',
              override: {
                useDatesTransform: true,
                formatType: {
                  'date-time': {
                    type: 'Date',
                    decode: 'parseDate',
                    decodeImport: { name: 'parseDate', importPath: './dates' },
                    encode: 'formatDate',
                    encodeImport: { name: 'formatDate', importPath: './dates' },
                  },
                },
              },
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const clientContent = await fs.promises.readFile(
          path.join(workspace, clientFile),
          'utf8',
        );
        const modelContent = await fs.promises.readFile(
          path.join(workspace, modelFile),
          'utf8',
        );

        expect(modelContent).toContain('createdAt: Date;');
        expect(clientContent).toContain("from './dates'");
        expect(clientContent).toContain('parseDate');
        expect(clientContent).toContain('formatDate');
        expect(clientContent).toContain(
          "data.createdAt = typeof data.createdAt === 'string' ? parseDate(data.createdAt as unknown as string) : data.createdAt;",
        );
        expect(clientContent).toContain(
          'copy.createdAt = copy.createdAt instanceof Date ? (formatDate(copy.createdAt) as unknown as Date) : copy.createdAt;',
        );
        expect(clientContent).not.toContain('new Date(');
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('generateSpec - formatType plain string opt-out under useDatesTransform', () => {
  it.each([
    {
      mode: 'single' as const,
      clientFile: 'endpoints.ts',
      modelFile: 'endpoints.ts',
    },
    {
      mode: 'split' as const,
      clientFile: 'endpoints.ts',
      modelFile: 'endpoints.schemas.ts',
    },
    {
      mode: 'tags' as const,
      clientFile: 'items.ts',
      modelFile: 'endpoints.schemas.ts',
    },
  ])(
    'keeps date as string while converting date-time to Date without decode or warnings in $mode mode',
    async ({ mode, clientFile, modelFile }) => {
      const workspace = await createTempWorkspace();
      const warn = vi.fn();
      try {
        const options = await normalizeOptions(
          {
            input: {
              target: {
                openapi: '3.0.3',
                info: { title: 'Repro', version: '1.0.0' },
                paths: {
                  '/items/{day}': {
                    get: {
                      tags: ['items'],
                      operationId: 'listItems',
                      parameters: [
                        {
                          name: 'day',
                          in: 'path',
                          required: true,
                          schema: {
                            type: 'string',
                            format: 'date',
                            default: '2026-01-01',
                          },
                        },
                        {
                          name: 'since',
                          in: 'query',
                          schema: { type: 'string', format: 'date' },
                        },
                      ],
                      responses: {
                        '200': {
                          description: 'ok',
                          content: {
                            'application/json': {
                              schema: {
                                type: 'array',
                                items: { $ref: '#/components/schemas/Item' },
                              },
                            },
                          },
                        },
                      },
                    },
                    post: {
                      tags: ['items'],
                      operationId: 'createItem',
                      parameters: [
                        {
                          name: 'day',
                          in: 'path',
                          required: true,
                          schema: { type: 'string', format: 'date' },
                        },
                      ],
                      requestBody: {
                        required: true,
                        content: {
                          'application/json': {
                            schema: { $ref: '#/components/schemas/Item' },
                          },
                        },
                      },
                      responses: {
                        '200': {
                          description: 'ok',
                          content: {
                            'application/json': {
                              schema: { $ref: '#/components/schemas/Item' },
                            },
                          },
                        },
                      },
                    },
                  },
                },
                components: {
                  schemas: {
                    Item: {
                      type: 'object',
                      required: ['createdAt', 'birthday'],
                      properties: {
                        createdAt: { type: 'string', format: 'date-time' },
                        birthday: { type: 'string', format: 'date' },
                      },
                    },
                  },
                },
              },
            },
            output: {
              target: './endpoints.ts',
              mode,
              client: 'fetch',
              override: {
                useDatesTransform: true,
                formatType: {
                  date: { type: 'string' },
                },
              },
            },
          },
          workspace,
        );
        await withReporter({ ...noopReporter, warn }, () =>
          generateSpec(workspace, options),
        );
        const clientContent = await fs.promises.readFile(
          path.join(workspace, clientFile),
          'utf8',
        );
        const modelContent = await fs.promises.readFile(
          path.join(workspace, modelFile),
          'utf8',
        );

        expect(modelContent).toContain('createdAt: Date;');
        expect(modelContent).toContain('birthday: string;');
        expect(clientContent).toContain('new Date(');
        expect(clientContent).not.toContain('.birthday =');
        expect(clientContent).not.toContain('encodedParams');
        expect(warn).not.toHaveBeenCalled();
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it.each<{
    label: string;
    client: 'angular' | 'fetch';
    retrievalClient?: 'httpClient' | 'httpResource';
  }>([
    {
      label: 'angular (httpResource)',
      client: 'angular',
      retrievalClient: 'httpResource',
    },
    {
      label: 'angular (httpClient)',
      client: 'angular',
      retrievalClient: 'httpClient',
    },
    { label: 'fetch', client: 'fetch' },
  ])(
    'applies formatType decoder and imports it for named path parameter defaults in $label (#5046)',
    async ({ client, retrievalClient }) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: {
              target: {
                openapi: '3.1.0',
                info: { title: 'Named FormatType Defaults', version: '1.0.0' },
                paths: {
                  '/a/{price}': {
                    get: {
                      operationId: 'getA',
                      parameters: [
                        {
                          name: 'price',
                          in: 'path',
                          required: true,
                          schema: {
                            type: 'string',
                            format: 'money',
                            default: '100',
                          },
                        },
                      ],
                      responses: {
                        '200': {
                          description: 'ok',
                          content: {
                            'application/json': {
                              schema: { type: 'string' },
                            },
                          },
                        },
                      },
                    },
                    put: {
                      operationId: 'putA',
                      parameters: [
                        {
                          name: 'price',
                          in: 'path',
                          required: true,
                          schema: {
                            type: 'string',
                            format: 'money',
                            default: '100',
                          },
                        },
                      ],
                      responses: {
                        '200': {
                          description: 'ok',
                          content: {
                            'application/json': {
                              schema: { type: 'string' },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            output: {
              target: './endpoints.ts',
              client,
              override: {
                useNamedParameters: true,
                ...(retrievalClient
                  ? { angular: { retrievalClient } }
                  : undefined),
                formatType: {
                  money: {
                    type: 'Money',
                    import: { name: 'Money', importPath: './money' },
                    decode: 'decodeMoney',
                    decodeImport: {
                      name: 'decodeMoney',
                      importPath: './money',
                    },
                    encode: 'encodeMoney',
                    encodeImport: {
                      name: 'encodeMoney',
                      importPath: './money',
                    },
                  },
                },
              },
            },
          },
          workspace,
        );

        await generateSpec(workspace, options);
        const generated = await fs.promises.readFile(
          path.join(workspace, 'endpoints.ts'),
          'utf8',
        );

        expect(generated).toMatch(
          /import\s*\{[^}]*\bdecodeMoney\b[^}]*\}\s*from\s*['"]\.\/money['"]/,
        );
        expect(generated).toContain(
          "{ price = decodeMoney('100') }: PutAPathParameters = {}",
        );
        if (retrievalClient !== 'httpResource') {
          expect(generated).toContain(
            "{ price = decodeMoney('100') }: GetAPathParameters = {}",
          );
        }
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
});

describe('generateSpec - warnings for unsupported OpenAPI features (#5008)', () => {
  const unsupportedSpec = {
    openapi: '3.2.0',
    info: { title: 'Unsupported Features', version: '1.0.0' },
    paths: {
      '/documents/{id}': {
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
          { $ref: '#/components/parameters/PathSessionCookie' },
          {
            name: 'pathRawQuery',
            in: 'querystring',
            content: {
              'application/x-www-form-urlencoded': {
                schema: { type: 'object' },
              },
            },
          },
        ],
        get: {
          operationId: 'getDocument',
          parameters: [
            { name: 'opTheme', in: 'cookie', schema: { type: 'string' } },
            { $ref: '#/components/parameters/OpRawFilter' },
          ],
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': { schema: { type: 'string' } },
              },
            },
          },
        },
        additionalOperations: {
          COPY: {
            operationId: 'copyDocument',
            responses: { '204': { description: 'Copied' } },
          },
        },
      },
    },
    components: {
      parameters: {
        PathSessionCookie: {
          name: 'session_id',
          in: 'cookie',
          schema: { type: 'string' },
        },
        OpRawFilter: {
          name: 'rawFilter',
          in: 'querystring',
          content: {
            'application/x-www-form-urlencoded': {
              schema: { type: 'object' },
            },
          },
        },
      },
    },
  } as unknown as OpenApiDocument;

  it('warns once per occurrence for cookie, querystring, and additionalOperations while generating supported operations', async () => {
    const workspace = await createTempWorkspace();
    const warn = vi.fn<(event: { message: string }) => void>();
    try {
      const options = await normalizeOptions(
        {
          input: { target: unsupportedSpec },
          output: {
            target: './api.ts',
            client: 'fetch',
            headers: true,
          },
        },
        workspace,
      );
      await withReporter({ ...noopReporter, warn }, () =>
        generateSpec(workspace, options),
      );
      const content = await fs.promises.readFile(
        path.join(workspace, 'api.ts'),
        'utf8',
      );

      expect(content).toContain('export const getDocument = async');
      expect(content).not.toContain('copyDocument');

      const messages = warn.mock.calls.map(([event]) => event.message);
      expect(messages).toHaveLength(5);
      expect(
        messages.some(
          (m) =>
            m.includes('in: cookie') &&
            m.includes('session_id') &&
            m.includes('GET /documents/{id}') &&
            m.includes('getDocument'),
        ),
      ).toBe(true);
      expect(
        messages.some(
          (m) =>
            m.includes('in: querystring') &&
            m.includes('pathRawQuery') &&
            m.includes('GET /documents/{id}') &&
            m.includes('getDocument'),
        ),
      ).toBe(true);
      expect(
        messages.some(
          (m) =>
            m.includes('in: cookie') &&
            m.includes('opTheme') &&
            m.includes('GET /documents/{id}') &&
            m.includes('getDocument'),
        ),
      ).toBe(true);
      expect(
        messages.some(
          (m) =>
            m.includes('in: querystring') &&
            m.includes('rawFilter') &&
            m.includes('GET /documents/{id}') &&
            m.includes('getDocument'),
        ),
      ).toBe(true);
      expect(
        messages.some(
          (m) =>
            m.includes('additionalOperations') &&
            m.includes('COPY') &&
            m.includes('/documents/{id}') &&
            m.includes('copyDocument'),
        ),
      ).toBe(true);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('produces no warnings for supported parameters and unrelated vendor extensions', async () => {
    const workspace = await createTempWorkspace();
    const warn = vi.fn();
    try {
      const controlSpec = {
        openapi: '3.1.0',
        info: { title: 'Control', version: '1.0.0' },
        paths: {
          '/items/{id}': {
            'x-path-vendor-ext': { enabled: true },
            get: {
              operationId: 'getItem',
              'x-op-vendor-ext': 'custom',
              parameters: [
                {
                  name: 'id',
                  in: 'path',
                  required: true,
                  schema: { type: 'string' },
                },
                { name: 'expand', in: 'query', schema: { type: 'boolean' } },
                { name: 'X-Trace', in: 'header', schema: { type: 'string' } },
              ],
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': { schema: { type: 'string' } },
                  },
                },
              },
            },
          },
        },
      } as unknown as OpenApiDocument;

      const options = await normalizeOptions(
        {
          input: { target: controlSpec },
          output: { target: './api.ts', client: 'fetch' },
        },
        workspace,
      );
      await withReporter({ ...noopReporter, warn }, () =>
        generateSpec(workspace, options),
      );

      expect(warn).not.toHaveBeenCalled();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('succeeds by default in the CLI and exits nonzero with --fail-on-warnings', async () => {
    const workspace = await createTempWorkspace();
    const cliPath = path.resolve(import.meta.dirname, '../dist/bin/orval.mjs');
    try {
      const specPath = path.join(workspace, 'spec.json');
      const outputPath = path.join(workspace, 'api.ts');
      await fs.promises.writeFile(
        specPath,
        JSON.stringify(unsupportedSpec, undefined, 2),
      );

      const defaultRun = spawnSync(
        process.execPath,
        [
          cliPath,
          '--input',
          specPath,
          '--output',
          outputPath,
          '--client',
          'fetch',
        ],
        { cwd: workspace, encoding: 'utf8' },
      );
      expect(defaultRun.status).toBe(0);
      const defaultOutput = `${defaultRun.stdout}\n${defaultRun.stderr}`;
      expect(defaultOutput).toContain('in: cookie');
      expect(defaultOutput).toContain('in: querystring');
      expect(defaultOutput).toContain('additionalOperations');
      const generated = await fs.promises.readFile(outputPath, 'utf8');
      expect(generated).toContain('export const getDocument = async');

      const strictRun = spawnSync(
        process.execPath,
        [
          cliPath,
          '--input',
          specPath,
          '--output',
          outputPath,
          '--client',
          'fetch',
          '--fail-on-warnings',
        ],
        { cwd: workspace, encoding: 'utf8' },
      );
      expect(strictRun.status).not.toBe(0);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('applies input.filters.schemas before warning about additionalOperations (#5008)', async () => {
    const workspace = await createTempWorkspace();
    const warn = vi.fn<(event: { message: string }) => void>();
    const schemaFilteredSpec = {
      openapi: '3.2.0',
      info: { title: 'Schema Filter', version: '1.0.0' },
      paths: {
        '/documents': {
          get: {
            operationId: 'getKeep',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Keep' },
                  },
                },
              },
            },
          },
          additionalOperations: {
            COPY: {
              operationId: 'copyDrop',
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/Drop' },
                    },
                  },
                },
              },
            },
            LOCK: {
              operationId: 'lockKeep',
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/Keep' },
                    },
                  },
                },
              },
            },
          },
        },
        '/custom-only': {
          get: {
            operationId: 'getDrop',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Drop' },
                  },
                },
              },
            },
          },
          additionalOperations: {
            PURGE: {
              operationId: 'purgeKeep',
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/Keep' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Keep: { type: 'object', properties: { id: { type: 'string' } } },
          Drop: { type: 'object', properties: { secret: { type: 'string' } } },
        },
      },
    } as unknown as OpenApiDocument;

    try {
      const options = await normalizeOptions(
        {
          input: {
            target: schemaFilteredSpec,
            filters: { schemas: ['Keep'] },
          },
          output: { target: './api.ts', client: 'fetch' },
        },
        workspace,
      );
      await withReporter({ ...noopReporter, warn }, () =>
        generateSpec(workspace, options),
      );

      const messages = warn.mock.calls.map(([event]) => event.message);
      expect(messages).toHaveLength(2);
      expect(
        messages.some((m) => m.includes('LOCK') && m.includes('lockKeep')),
      ).toBe(true);
      expect(
        messages.some((m) => m.includes('PURGE') && m.includes('purgeKeep')),
      ).toBe(true);
      expect(
        messages.some((m) => m.includes('COPY') || m.includes('copyDrop')),
      ).toBe(false);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - runtimeValidation Error/ErrorSchema alias collision (#4975)', () => {
  const collidingSpec: OpenApiDocument = {
    openapi: '3.0.3',
    info: { title: 'Error Collision', version: '1.0.0' },
    paths: {
      '/x': {
        get: {
          operationId: 'readX',
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Error' },
                },
              },
            },
          },
        },
      },
      '/y': {
        get: {
          operationId: 'readY',
          responses: {
            '200': {
              description: 'ok',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ErrorSchema' },
                },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Error: {
          type: 'object',
          properties: {
            nested: { $ref: '#/components/schemas/ErrorSchema' },
          },
        },
        ErrorSchema: {
          type: 'object',
          properties: { msg: { type: 'string' } },
        },
      },
    },
  };

  it.each([
    {
      label: 'angular',
      client: 'angular' as const,
      override: { angular: { runtimeValidation: true } },
    },
    {
      label: 'angular-query',
      client: 'angular-query' as const,
      override: { query: { runtimeValidation: true } },
    },
    {
      label: 'fetch (inline)',
      client: 'fetch' as const,
      override: { fetch: { runtimeValidation: true } },
    },
    {
      label: 'fetch (shared)',
      client: 'fetch' as const,
      override: {
        fetch: {
          runtimeValidation: true,
          runtimeImplementationStyle: 'shared' as const,
        },
      },
    },
    {
      label: 'swr',
      client: 'swr' as const,
      override: { fetch: { runtimeValidation: true } },
    },
  ])(
    'aliases Error as ErrorSchema2 for $label when ErrorSchema also exists',
    async ({ client, override }) => {
      const workspace = await createTempWorkspace();
      try {
        const options = await normalizeOptions(
          {
            input: { target: collidingSpec },
            output: {
              target: './api.ts',
              client,
              schemas: { type: 'zod', path: './model' },
              override,
            },
          },
          workspace,
        );
        await generateSpec(workspace, options);
        const content = await fs.promises.readFile(
          path.join(workspace, 'api.ts'),
          'utf8',
        );

        expect(content).toContain('Error as ErrorSchema2');
        expect(content).not.toContain('Error as ErrorSchema,');
        expect(content).not.toContain('Error as ErrorSchema\n');
        expect(content).toContain('ErrorSchema2.parse(');
        expect(content).toContain('ErrorSchema.parse(');
      } finally {
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );

  it('keeps Error as ErrorSchema when no colliding ErrorSchema exists', async () => {
    const workspace = await createTempWorkspace();
    const nonCollidingSpec: OpenApiDocument = {
      openapi: '3.0.3',
      info: { title: 'No Collision', version: '1.0.0' },
      paths: {
        '/x': {
          get: {
            operationId: 'readX',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Error' },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Error: {
            type: 'object',
            properties: { msg: { type: 'string' } },
          },
        },
      },
    };
    try {
      const options = await normalizeOptions(
        {
          input: { target: nonCollidingSpec },
          output: {
            target: './api.ts',
            client: 'fetch',
            schemas: { type: 'zod', path: './model' },
            override: { fetch: { runtimeValidation: true } },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const content = await fs.promises.readFile(
        path.join(workspace, 'api.ts'),
        'utf8',
      );

      expect(content).toContain('Error as ErrorSchema');
      expect(content).not.toContain('ErrorSchema2');
      expect(content).toContain('ErrorSchema.parse(');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('forwards the collision-free alias to Angular multi-content JSON responses and httpResource mutations (#4975)', async () => {
    const workspace = await createTempWorkspace();
    const angularMultiSpec: OpenApiDocument = {
      openapi: '3.0.3',
      info: { title: 'Angular Multi + Mutation', version: '1.0.0' },
      paths: {
        '/multi': {
          get: {
            operationId: 'readMulti',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Error' },
                  },
                  'text/plain': { schema: { type: 'string' } },
                },
              },
            },
          },
          post: {
            operationId: 'createError',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Error' },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          Error: { type: 'object', properties: { msg: { type: 'string' } } },
          ErrorSchema: {
            type: 'object',
            properties: { detail: { type: 'string' } },
          },
        },
      },
    };
    try {
      const httpClientOpts = await normalizeOptions(
        {
          input: { target: angularMultiSpec },
          output: {
            target: './client.ts',
            client: 'angular',
            schemas: { type: 'zod', path: './model' },
            override: { angular: { runtimeValidation: true } },
          },
        },
        workspace,
      );
      await generateSpec(workspace, httpClientOpts);
      const clientCode = await fs.promises.readFile(
        path.join(workspace, 'client.ts'),
        'utf8',
      );
      expect(clientCode).toContain('Error as ErrorSchema2');
      expect(clientCode).toContain('ErrorSchema2.parse(');
      expect(clientCode).not.toContain('ErrorSchema.parse(');

      const resourceOpts = await normalizeOptions(
        {
          input: { target: angularMultiSpec },
          output: {
            target: './resource.ts',
            client: 'angular',
            schemas: { type: 'zod', path: './model' },
            override: {
              angular: {
                retrievalClient: 'httpResource',
                runtimeValidation: true,
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, resourceOpts);
      const resourceCode = await fs.promises.readFile(
        path.join(workspace, 'resource.ts'),
        'utf8',
      );
      expect(resourceCode).toContain('Error as ErrorSchema2');
      expect(resourceCode).toContain('ErrorSchema2.parse(');
      expect(resourceCode).not.toContain('ErrorSchema.parse(');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('avoids colliding with custom helper bindings such as paramsSerializer named ErrorSchema2 (#4975)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await fs.promises.writeFile(
        path.join(workspace, 'serializer.ts'),
        'export const ErrorSchema2 = (params: Record<string, unknown>) => "";\n',
      );
      const spec: OpenApiDocument = {
        openapi: '3.0.3',
        info: { title: 'Helper Collision', version: '1.0.0' },
        paths: {
          '/x': {
            get: {
              operationId: 'readX',
              parameters: [
                { name: 'q', in: 'query', schema: { type: 'string' } },
              ],
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/Error' },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            Error: { type: 'object', properties: { msg: { type: 'string' } } },
            ErrorSchema: {
              type: 'object',
              properties: { detail: { type: 'string' } },
            },
          },
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './api.ts',
            client: 'fetch',
            schemas: { type: 'zod', path: './model' },
            override: {
              fetch: { runtimeValidation: true },
              paramsSerializer: {
                path: './serializer.ts',
                name: 'ErrorSchema2',
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const content = await fs.promises.readFile(
        path.join(workspace, 'api.ts'),
        'utf8',
      );
      expect(content).toContain('Error as ErrorSchema3');
      expect(content).toContain('ErrorSchema3.parse(');
      expect(content).toContain("import { ErrorSchema2 } from './serializer'");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('reserves baseUrl runtime imports, formatType imports, and query helper bindings (#4975)', async () => {
    const workspace = await createTempWorkspace();
    try {
      await fs.promises.writeFile(
        path.join(workspace, 'query-key.ts'),
        'export const ErrorSchema4 = (key: unknown[]) => key;\n',
      );
      const spec: OpenApiDocument = {
        openapi: '3.0.3',
        info: { title: 'Runtime Imports Collision', version: '1.0.0' },
        paths: {
          '/x/{id}': {
            get: {
              operationId: 'readX',
              parameters: [
                {
                  name: 'id',
                  in: 'path',
                  required: true,
                  schema: { type: 'string', format: 'customId' },
                },
              ],
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: { $ref: '#/components/schemas/Error' },
                    },
                  },
                },
              },
            },
          },
        },
        components: {
          schemas: {
            Error: { type: 'object', properties: { msg: { type: 'string' } } },
            ErrorSchema: {
              type: 'object',
              properties: { detail: { type: 'string' } },
            },
          },
        },
      };
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './api.ts',
            client: 'react-query',
            schemas: { type: 'zod', path: './model' },
            baseUrl: {
              runtime: 'ErrorSchema2',
              imports: [{ name: 'ErrorSchema2', importPath: './config' }],
            },
            override: {
              fetch: { runtimeValidation: true },
              query: {
                queryKey: { path: './query-key.ts', name: 'ErrorSchema4' },
              },
              formatType: {
                customId: {
                  type: 'string',
                  encode: 'ErrorSchema3',
                  encodeImport: {
                    name: 'ErrorSchema3',
                    importPath: './codec',
                  },
                },
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const content = await fs.promises.readFile(
        path.join(workspace, 'api.ts'),
        'utf8',
      );
      expect(content).toContain('Error as ErrorSchema5');
      expect(content).toContain('ErrorSchema5.parse(');
      expect(content).toMatch(
        /import\s*\{\s*ErrorSchema2\s*\}\s*from\s*'(\.\/config)'/,
      );
      expect(content).toMatch(
        /import\s*\{\s*ErrorSchema3\s*\}\s*from\s*'(\.\/codec)'/,
      );
      expect(content).toMatch(
        /import\s*\{\s*ErrorSchema4\s*\}\s*from\s*'(\.\/query-key)'/,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('generateSpec - mcp output mode', () => {
  const generateMcp = async (mode?: OutputMode) => {
    const workspace = await createTempWorkspace();
    try {
      await outputFile(path.join(workspace, 'src/existing.ts'), '');
      const options = await normalizeOptions(
        {
          input: { target: PETSTORE_SPEC },
          output: {
            target: './src/handlers.ts',
            client: 'mcp',
            mode,
            clean: true,
          },
        },
        workspace,
      );
      const error: unknown = await generateSpec(workspace, options).catch(
        (error: unknown) => error,
      );
      return { error, files: await readdir(path.join(workspace, 'src')) };
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  };

  it.each<OutputMode>(['split', 'tags', 'tags-split'])(
    'rejects %s before it cleans or writes',
    async (mode) => {
      const { error, files } = await generateMcp(mode);

      expect(String(error)).toContain(
        `\`client: 'mcp'\` only supports \`mode: 'single'\` (got \`${mode}\`)`,
      );
      expect(files).toEqual(['existing.ts']);
    },
  );

  it.each([undefined, 'single'] as const)('accepts %s', async (mode) => {
    const { error, files } = await generateMcp(mode);

    expect(error).toBeUndefined();
    expect(files).toContain('mcp-server.ts');
  });
});
