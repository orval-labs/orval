import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

import {
  dynamicImport,
  type OpenApiDocument,
  type ZodOptions,
} from '@orval/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

// A declared error body must not be validated against the success schema
// (#4609): an object schema rejects it just like a primitive one does.
const spec: OpenApiDocument = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '0.0.0' },
  paths: {
    '/pets/{id}': {
      get: {
        operationId: 'getPet',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          200: {
            description: 'The pet.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Pet' },
              },
            },
          },
          404: {
            description: 'No such pet.',
            content: {
              'application/problem+json': {
                schema: { $ref: '#/components/schemas/Problem' },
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
        properties: { id: { type: 'string' }, name: { type: 'string' } },
      },
      Problem: {
        type: 'object',
        required: ['title', 'status'],
        properties: { title: { type: 'string' }, status: { type: 'integer' } },
      },
    },
  },
};

const respond = (status: number, body: unknown, contentType: string) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': contentType },
      }),
    ),
  );
};

describe.each(['inline', 'shared'] as const)(
  'fetch runtimeValidation with %s runtime',
  (runtimeImplementationStyle) => {
    let workspace: string;

    beforeEach(async () => {
      workspace = await mkdtemp(
        path.resolve(import.meta.dirname, '../../../tests/.orval-error-body-'),
      );
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './client.ts',
            schemas: { path: './model', type: 'zod' },
            client: 'fetch',
            override: {
              header: false,
              zod: { version: 4 } as ZodOptions,
              fetch: { runtimeValidation: true, runtimeImplementationStyle },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
    });

    afterEach(async () => {
      vi.unstubAllGlobals();
      await rm(workspace, { recursive: true, force: true });
    });

    const load = () =>
      dynamicImport<{ getPet: (id: string) => Promise<unknown> }>(
        './client.ts',
        workspace,
        false,
      );

    it('validates a 2xx body against the success schema', async () => {
      const { getPet } = await load();
      respond(200, { id: '1', name: 'Rex' }, 'application/json');
      await expect(getPet('1')).resolves.toMatchObject({
        status: 200,
        data: { id: '1', name: 'Rex' },
      });

      respond(200, { id: '1' }, 'application/json');
      await expect(getPet('1')).rejects.toMatchObject({ name: 'ZodError' });
    });

    it('returns a declared error body unvalidated', async () => {
      const { getPet } = await load();
      respond(
        404,
        { title: 'Not Found', status: 404 },
        'application/problem+json',
      );
      await expect(getPet('1')).resolves.toMatchObject({
        status: 404,
        data: { title: 'Not Found', status: 404 },
      });
    });
  },
);

describe.each([
  ['zod', 'ZodError', 'inline'],
  ['valibot', 'StandardSchemaError', 'inline'],
  ['zod', 'ZodError', 'shared'],
  ['valibot', 'StandardSchemaError', 'shared'],
] as const)(
  'fetch runtimeValidation.errorResponses with %s schemas, %s error, %s runtime',
  (schemaType, errorName, runtimeImplementationStyle) => {
    let workspace: string;

    beforeEach(async () => {
      workspace = await mkdtemp(
        path.resolve(import.meta.dirname, '../../../tests/.orval-error-body-'),
      );
      const options = await normalizeOptions(
        {
          input: { target: spec },
          output: {
            target: './client.ts',
            schemas: { path: './model', type: schemaType },
            client: 'fetch',
            override: {
              header: false,
              zod: { version: 4 } as ZodOptions,
              fetch: {
                runtimeValidation: { errorResponses: true },
                runtimeImplementationStyle,
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
    });

    afterEach(async () => {
      vi.unstubAllGlobals();
      await rm(workspace, { recursive: true, force: true });
    });

    const load = () =>
      dynamicImport<{ getPet: (id: string) => Promise<unknown> }>(
        './client.ts',
        workspace,
        false,
      );

    it('validates a declared error body against its own schema', async () => {
      const { getPet } = await load();
      respond(
        404,
        { title: 'Not Found', status: 404 },
        'application/problem+json',
      );
      await expect(getPet('1')).resolves.toMatchObject({
        status: 404,
        data: { title: 'Not Found', status: 404 },
      });

      respond(404, { detail: 'nope' }, 'application/problem+json');
      await expect(getPet('1')).rejects.toMatchObject({ name: errorName });
    });

    it('returns an empty declared error body unvalidated', async () => {
      const { getPet } = await load();
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response('', {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
        ),
      );
      await expect(getPet('1')).resolves.toMatchObject({ status: 404 });
    });

    it('returns an undeclared error status unvalidated', async () => {
      const { getPet } = await load();
      respond(500, { anything: true }, 'application/json');
      await expect(getPet('1')).resolves.toMatchObject({
        status: 500,
        data: { anything: true },
      });
    });

    it('still validates the success body', async () => {
      const { getPet } = await load();
      respond(200, { id: '1' }, 'application/json');
      await expect(getPet('1')).rejects.toMatchObject({ name: errorName });
    });
  },
);

describe('fetch runtimeValidation.errorResponses generated code', () => {
  let workspace: string | undefined;

  afterEach(async () => {
    if (workspace) await rm(workspace, { recursive: true, force: true });
    workspace = undefined;
  });

  const generate = async (
    fetch: Record<string, unknown>,
    target: OpenApiDocument = spec,
  ) => {
    const dir = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-error-body-'),
    );
    workspace = dir;
    const options = await normalizeOptions(
      {
        input: { target },
        output: {
          target: './client.ts',
          schemas: { path: './model', type: 'zod' },
          client: 'fetch',
          override: {
            header: false,
            zod: { version: 4 } as ZodOptions,
            fetch: { runtimeValidation: { errorResponses: true }, ...fetch },
          },
        },
      },
      dir,
    );
    await generateSpec(dir, options);
    return readFile(path.join(dir, 'client.ts'), 'utf8');
  };

  it('types and imports a validated error body as its Output alias', async () => {
    const client = await generate({});
    expect(client).toContain('Problem.parse(parsedBody)');
    expect(client).toContain('data: ProblemOutput');
    expect(client).toMatch(/import type \{[^}]*ProblemOutput/);
  });

  it('validates error bodies in the shared runtime style', async () => {
    const client = await generate({ runtimeImplementationStyle: 'shared' });
    expect(client).toContain('status === 404 ? Problem.parse(data)');
    expect(client).toContain('404: ProblemOutput');
    expect(client).toMatch(/import type \{[^}]*ProblemOutput/);
  });

  it.each(['inline', 'shared'] as const)(
    'leaves error bodies alone with forceSuccessResponse (%s)',
    async (runtimeImplementationStyle) => {
      const client = await generate({
        forceSuccessResponse: true,
        runtimeImplementationStyle,
      });
      expect(client).not.toContain('Problem.parse');
      expect(client).not.toContain('ProblemOutput');
    },
  );

  it('shares one branch between statuses with the same schema', async () => {
    const target = structuredClone(spec);
    const responses = target.paths?.['/pets/{id}']?.get?.responses;
    if (!responses) throw new Error('spec shape changed');
    responses[410] = {
      description: 'Gone.',
      content: {
        'application/problem+json': {
          schema: { $ref: '#/components/schemas/Problem' },
        },
      },
    };
    const client = await generate(
      { runtimeImplementationStyle: 'shared' },
      target,
    );
    expect(client).toContain(
      'status === 404 || status === 410 ? Problem.parse(data)',
    );
  });

  it('skips a status whose JSON media types use different schemas', async () => {
    const target = structuredClone(spec);
    const responses = target.paths?.['/pets/{id}']?.get?.responses;
    if (!responses) throw new Error('spec shape changed');
    responses[404] = {
      description: 'No such pet.',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/Problem' },
        },
        'application/problem+json': {
          schema: { $ref: '#/components/schemas/Pet' },
        },
      },
    };
    const client = await generate({}, target);
    expect(client).not.toContain('res.status === 404 ?');
  });

  it('skips an error response without content', async () => {
    const target = structuredClone(spec);
    const responses = target.paths?.['/pets/{id}']?.get?.responses;
    if (!responses || !target.components) throw new Error('spec shape changed');
    target.components.responses = { NotFound: { description: 'Not found.' } };
    responses[404] = { $ref: '#/components/responses/NotFound' };
    const client = await generate({}, target);
    expect(client).not.toContain('res.status === 404 ?');
  });

  it('skips error bodies with useDatesTransform', async () => {
    const target = structuredClone(spec);
    const problem = target.components?.schemas?.Problem;
    if (
      !problem ||
      typeof problem !== 'object' ||
      !('properties' in problem) ||
      !problem.properties
    )
      throw new Error('spec shape changed');
    problem.properties.at = { type: 'string', format: 'date-time' };
    workspace = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-error-body-'),
    );
    const options = await normalizeOptions(
      {
        input: { target },
        output: {
          target: './client.ts',
          schemas: { path: './model', type: 'zod' },
          client: 'fetch',
          override: {
            header: false,
            useDates: true,
            useDatesTransform: true,
            zod: { version: 4 } as ZodOptions,
            fetch: { runtimeValidation: { errorResponses: true } },
          },
        },
      },
      workspace,
    );
    await generateSpec(workspace, options);
    const client = await readFile(path.join(workspace, 'client.ts'), 'utf8');
    expect(client).not.toContain('Problem.parse');
  });

  it.each(['inline', 'shared'] as const)(
    'skips error bodies without includeHttpResponseReturnType (%s)',
    async (runtimeImplementationStyle) => {
      const client = await generate({
        includeHttpResponseReturnType: false,
        runtimeImplementationStyle,
      });
      expect(client).not.toContain('Problem.parse');
    },
  );
});

describe('zod import of an array response with the shared runtime (#5079)', () => {
  const arraySpec: OpenApiDocument = {
    openapi: '3.1.0',
    info: { title: 'Demo', version: '0.0.0' },
    paths: {
      '/events': {
        get: {
          operationId: 'listEvents',
          responses: {
            200: {
              description: 'Events.',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/Event' },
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
        Event: {
          type: 'object',
          required: ['at'],
          properties: { at: { type: 'string' } },
        },
      },
    },
  };

  let workspace: string | undefined;

  afterEach(async () => {
    if (workspace) await rm(workspace, { recursive: true, force: true });
    workspace = undefined;
  });

  it.each(['fetch', 'pinia-colada', 'swr', 'react-query'] as const)(
    'imports zod once for %s',
    async (client) => {
      workspace = await mkdtemp(
        path.resolve(import.meta.dirname, '../../../tests/.orval-5079-'),
      );
      const options = await normalizeOptions(
        {
          input: { target: arraySpec },
          output: {
            target: './client.ts',
            schemas: { path: './model', type: 'zod' },
            client,
            httpClient: 'fetch',
            override: {
              header: false,
              zod: { version: 4 } as ZodOptions,
              fetch: {
                runtimeValidation: true,
                runtimeImplementationStyle: 'shared',
              },
            },
          },
        },
        workspace,
      );
      await generateSpec(workspace, options);
      const content = await readFile(path.join(workspace, 'client.ts'), 'utf8');
      expect(content.match(/from 'zod'/g)).toHaveLength(1);
      expect(content).toContain('zod.array(');
    },
  );
});
