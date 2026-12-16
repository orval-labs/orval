import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, it } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generate } from './generate';

it.each([
  {
    variant: 'with schema-less text/plain',
    plainText: true,
    exclude: ['text/markdown'],
    expected: 'unknown',
  },
  {
    variant: 'with text/plain excluded',
    plainText: true,
    exclude: ['text/markdown', 'text/plain'],
    expected: 'Pet | PetPreview',
  },
  {
    variant: 'with only JSON media types declared',
    plainText: false,
    exclude: ['text/markdown'],
    expected: 'Pet | PetPreview',
  },
  {
    variant: 'without a client target under NodeNext ESM',
    schemasOnly: true,
    plainText: false,
    exclude: ['text/markdown'],
    expected: 'Pet | PetPreview',
  },
])('generates a response lookup $variant', async (scenario) => {
  const { plainText, exclude, expected, schemasOnly } = scenario;
  const compilerOptions = {
    module: schemasOnly ? 'nodenext' : 'esnext',
    moduleResolution: schemasOnly ? 'nodenext' : 'bundler',
  } as const;
  const workspace = await mkdtemp(path.join(tmpdir(), 'orval-manifest-'));
  try {
    const petResponse = {
      description: 'Pet',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/Pet' },
        },
        'application/vnd.pet-preview+json': {
          schema: { $ref: '#/components/schemas/PetPreview' },
        },
        ...(plainText ? { 'text/plain': {} } : {}),
      },
    };
    await generate(
      {
        input: {
          target: {
            openapi: '3.1.0',
            info: { title: 'Petstore', version: '1.0.0' },
            paths: {
              '/pet': {
                post: {
                  operationId: 'createPet',
                  requestBody: {
                    content: {
                      'application/json': {
                        schema: { type: 'string', format: 'pet-input' },
                      },
                    },
                  },
                  responses: { 204: { description: 'Created' } },
                },
                get: {
                  operationId: 'getPet',
                  responses: {
                    200: petResponse,
                    201: {
                      description: 'Created',
                      content: { 'application/json': {} },
                    },
                    202: {
                      description: 'Filtered out',
                      content: { 'text/markdown': {} },
                    },
                    203: { $ref: '#/components/responses/PetResponse' },
                    204: { description: 'No content' },
                    404: {
                      description: 'Not found',
                      content: {
                        'application/json': {
                          schema: { type: 'string', format: 'pet-error' },
                        },
                      },
                    },
                    409: {
                      description: 'Conflict',
                      content: {
                        'application/json': {
                          schema: { type: 'string', format: 'pet-conflict' },
                        },
                      },
                    },
                    '4XX': {
                      description: 'Other client error',
                      content: {
                        'application/json': { schema: { type: 'string' } },
                      },
                    },
                    default: {
                      description: 'Unspecified error',
                      content: { 'application/json': { schema: true } },
                    },
                  },
                },
              },
            },
            components: {
              responses: { PetResponse: petResponse },
              schemas: {
                Pet: { type: 'object', properties: { id: { type: 'string' } } },
                PetPreview: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
              },
            },
          },
        },
        output: {
          client: 'fetch',
          target: schemasOnly ? undefined : './endpoints.ts',
          schemas: './models',
          tsconfig: { compilerOptions },
          operationManifest: {
            path: './metadata/operations.ts',
            responsesByStatus: true,
          },
          override: {
            contentType: { exclude },
            fetch: { includeHttpResponseReturnType: false },
            formatType: {
              'pet-input': {
                type: 'PetInput',
                import: { name: 'PetInput', importPath: 'pet-types' },
              },
              'pet-error': {
                type: 'PetError',
                import: {
                  name: 'PetError',
                  importPath: schemasOnly ? '../errors.js' : './errors.js',
                },
              },
              'pet-conflict': {
                type: 'PetConflict',
                import: { name: 'PetConflict', importPath: 'pet-types' },
              },
            },
          },
        },
      },
      workspace,
      { throwOnError: true, logLevel: 'error' },
    );

    if (schemasOnly) {
      expect((await readdir(workspace)).toSorted()).toEqual([
        'metadata',
        'models',
      ]);
      await writeFile(
        path.join(workspace, 'package.json'),
        '{"type":"module"}',
      );
    }
    expect(
      await readFile(path.join(workspace, 'metadata/operations.ts'), 'utf8'),
    ).toContain("from '../errors.js'");

    expect(
      typeCheck(
        {
          'errors.ts': `export type PetError = 'PET_NOT_FOUND';`,
          'pet-types.d.ts': `declare module 'pet-types' { export type PetConflict = 'PET_CONFLICT'; export type PetInput = 'NEW_PET'; }`,
          'assertions.ts': `
            import { operations, type OperationTypes } from './metadata/operations.js';
            import type { Pet, PetPreview } from './models/index.js';
            import type { PetError } from './errors.js';
            import type { PetConflict } from 'pet-types';

            export const method: 'GET' = operations.getPet.method;
            type Responses = OperationTypes['getPet']['responsesByStatus'];
            type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
              (<T>() => T extends B ? 1 : 2) ? true : false;
            type Check<T extends true> = T;
            export type Body = Check<Equal<OperationTypes['createPet']['body'], 'NEW_PET'>>;
            export type Keys = Check<Equal<keyof Responses, 200 | 201 | 203 | 204 | 404 | 409 | '4XX' | 'default'>>;
            export type Success = Check<Equal<Responses[200], ${expected}>>;
            export type NoSchema = Check<Equal<Responses[201], unknown>>;
            export type Referenced = Check<Equal<Responses[203], ${expected}>>;
            export type NoContent = Check<Equal<Responses[204], void>>;
            export type NotFound = Check<Equal<Responses[404], PetError>>;
            export type Conflict = Check<Equal<Responses[409], PetConflict>>;
            export type Range = Check<Equal<Responses['4XX'], string>>;
            export type Default = Check<Equal<Responses['default'], unknown>>;
          `,
        },
        {
          cwd: workspace,
          compilerOptions: {
            strict: true,
            ...compilerOptions,
            target: 'ES2022',
          },
        },
      ),
    ).toEqual([]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it.each([
  {
    variant: 'with a separate models directory',
    schemas: './models',
    requestHeaders: true,
    manifestTypes: true,
    endpoint: './endpoints',
  },
  {
    variant: 'in tags-split mode without a separate models directory',
    mode: 'tags-split' as const,
    requestHeaders: true,
    manifestTypes: true,
    endpoint: './pets/pets',
  },
  {
    variant: 'when positional headers are enabled',
    schemas: './models',
    positionalHeaders: true,
    manifestTypes: true,
    endpoint: './endpoints',
  },
  {
    variant: 'by default',
    schemas: './models',
    manifestTypes: true,
    endpoint: './endpoints',
  },
  {
    variant: 'with manifest types disabled',
    schemas: './models',
    requestHeaders: true,
    manifestTypes: false,
    endpoint: './endpoints',
  },
])('generates the expected request header types $variant', async (scenario) => {
  const {
    schemas,
    mode,
    requestHeaders,
    positionalHeaders,
    manifestTypes,
    endpoint,
  } = scenario;
  const workspace = await mkdtemp(path.join(tmpdir(), 'orval-manifest-'));
  try {
    await generate(
      {
        input: {
          target: {
            openapi: '3.1.0',
            info: { title: 'Petstore', version: '1.0.0' },
            paths: {
              '/pets': {
                parameters: [
                  { $ref: '#/components/parameters/IdempotencyKey' },
                ],
                post: {
                  operationId: 'createPet',
                  tags: ['pets'],
                  parameters: [
                    {
                      in: 'header',
                      name: 'X-Trace-Id',
                      schema: { type: 'string' },
                    },
                  ],
                  requestBody: {
                    required: true,
                    content: {
                      'application/json': {
                        schema: { $ref: '#/components/schemas/NewPet' },
                      },
                    },
                  },
                  responses: { 204: { description: 'Created' } },
                },
              },
              '/pets/health': {
                get: {
                  operationId: 'getPetHealth',
                  tags: ['pets'],
                  responses: { 204: { description: 'Healthy' } },
                },
              },
            },
            components: {
              parameters: {
                IdempotencyKey: {
                  in: 'header',
                  name: 'Idempotency-Key',
                  required: true,
                  schema: { type: 'string' },
                },
              },
              schemas: {
                NewPet: {
                  type: 'object',
                  required: ['name'],
                  properties: { name: { type: 'string' } },
                },
              },
            },
          },
        },
        output: {
          client: 'fetch',
          target: './endpoints.ts',
          schemas,
          mode,
          headers: positionalHeaders,
          operationManifest: {
            path: './metadata/operations.ts',
            types: manifestTypes,
            requestHeaders,
          },
        },
      },
      workspace,
      { throwOnError: true, logLevel: 'error' },
    );

    const hasHeaderType =
      positionalHeaders || (manifestTypes && requestHeaders);
    const manifest = await readFile(
      path.join(workspace, 'metadata/operations.ts'),
      'utf8',
    );
    expect(manifest.includes('export type OperationTypes')).toBe(manifestTypes);
    if (schemas && !hasHeaderType) {
      expect((await readdir(path.join(workspace, schemas))).sort()).toEqual([
        'idempotencyKeyParameter.ts',
        'index.ts',
        'newPet.ts',
      ]);
    }

    const manifestAssertions = manifestTypes
      ? `
        import type { OperationTypes } from './metadata/operations';
        type Headers = OperationTypes['createPet']['headers'];
        export type RequestHeaders = Check<Equal<Headers, ${hasHeaderType ? 'HeaderShape' : 'never'}>>;
        export type NoHeaders = Check<Equal<OperationTypes['getPetHealth']['headers'], never>>;
      `
      : '';
    const headerUsage =
      manifestTypes && hasHeaderType
        ? `
        const headers = { 'Idempotency-Key': 'pet-123' } satisfies Headers;
        // @ts-expect-error Idempotency-Key is required.
        const missingKey = { 'X-Trace-Id': 'trace-123' } satisfies Headers;
        ${
          positionalHeaders
            ? `createPet({ name: 'Poppy' }, headers, { signal: new AbortController().signal });`
            : `createPet({ name: 'Poppy' });
             createPet({ name: 'Poppy' }, { headers });`
        }
      `
        : '';

    expect(
      typeCheck(
        {
          'assertions.ts': `
            import { createPet } from '${endpoint}';
            import { operations } from './metadata/operations';

            type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
              (<T>() => T extends B ? 1 : 2) ? true : false;
            type Check<T extends true> = T;
            type HeaderShape = { 'Idempotency-Key': string; 'X-Trace-Id'?: string };
            export type RuntimeManifest = Check<Equal<Extract<'headers', keyof typeof operations.createPet>, never>>;
            export type EndpointArgs = Check<Equal<Parameters<typeof createPet>, [
              body: { name: string }, ${positionalHeaders ? 'headers: HeaderShape, ' : ''}options?: RequestInit
            ]>>;
            ${manifestAssertions}
            ${headerUsage}
          `,
        },
        {
          cwd: workspace,
          compilerOptions: {
            strict: true,
            module: 'ESNext',
            moduleResolution: 'Bundler',
            target: 'ES2022',
          },
        },
      ),
    ).toEqual([]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it.each([false, true])('header name collisions (%s)', async (useReadonly) => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'orval-manifest-'));
  try {
    await generate(
      {
        input: {
          target: {
            openapi: '3.1.0',
            info: { title: 'Petstore', version: '1.0.0' },
            paths: {
              '/pets': {
                get: {
                  operationId: 'getPet',
                  parameters: [
                    {
                      in: 'query',
                      name: 'x-version',
                      required: true,
                      schema: { type: 'string', enum: ['query'] },
                    },
                    {
                      in: 'header',
                      name: 'x-version',
                      required: true,
                      schema: { type: 'string', enum: ['header'] },
                    },
                    {
                      in: 'header',
                      name: 'x-mode',
                      required: true,
                      schema: { type: 'string', enum: ['read', 'write'] },
                    },
                    {
                      in: 'header',
                      name: 'x_mode',
                      required: true,
                      schema: { type: 'string', enum: ['live', 'test'] },
                    },
                    {
                      in: 'header',
                      name: 'x-labels',
                      schema: { type: 'array', items: { type: 'string' } },
                    },
                  ],
                  responses: {
                    200: {
                      description: 'Pet',
                      content: {
                        'application/json': {
                          schema: {
                            $ref: '#/components/schemas/GetPetHeaders',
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
                GetPetHeaders: {
                  type: 'object',
                  required: ['id'],
                  properties: { id: { type: 'string' } },
                },
              },
            },
          },
        },
        output: {
          client: 'fetch',
          target: './endpoints.ts',
          schemas: './models',
          headers: false,
          override: { useReadonly },
          operationManifest: { requestHeaders: true },
        },
      },
      workspace,
      { throwOnError: true, logLevel: 'error' },
    );

    expect(
      typeCheck(
        {
          'assertions.ts': `
            import type { OperationTypes } from './endpoints.operations';

            type GetPet = OperationTypes['getPet'];
            type Headers = GetPet['headers'];
            type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
              (<T>() => T extends B ? 1 : 2) ? true : false;
            type Check<T extends true> = T;
            export type HyphenatedMode = Check<Equal<Headers['x-mode'], 'read' | 'write'>>;
            export type UnderscoredMode = Check<Equal<Headers['x_mode'], 'live' | 'test'>>;
            export type Labels = Check<Equal<Headers['x-labels'], ${useReadonly ? 'readonly ' : ''}string[] | undefined>>;
            export const query = { 'x-version': 'query' } satisfies GetPet['query'];
            export const headers: Headers = { 'x-version': 'header', 'x-mode': 'read', x_mode: 'live' };
            ${useReadonly ? '// @ts-expect-error Header fields are readonly.' : ''}
            headers['x-mode'] = 'write';
            export const response = { id: 'pet-123' } satisfies GetPet['response'];
          `,
        },
        {
          cwd: workspace,
          compilerOptions: {
            strict: true,
            module: 'ESNext',
            moduleResolution: 'Bundler',
            target: 'ES2022',
          },
        },
      ),
    ).toEqual([]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
