import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type {
  OpenApiDocument,
  OpenApiSchemaObject,
  OutputOptions,
} from '@orval/core';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const object: OpenApiSchemaObject = {
  type: 'object',
  properties: { code: { type: 'integer' } },
};

const json = (schema: OpenApiSchemaObject) => ({
  description: 'd',
  content: { 'application/json': { schema } },
});

/** A query and a mutation whose errors are the first of the `schemas`. */
const spec = (...schemas: string[]): OpenApiDocument => {
  const responses = {
    '200': json({ type: 'string' }),
    default: json(
      schemas.length > 0
        ? { $ref: `#/components/schemas/${schemas[0]}` }
        : object,
    ),
  };
  return {
    openapi: '3.1.0',
    info: { title: 'Errors', version: '1.0.0' },
    paths: {
      '/items': {
        get: { operationId: 'getItems', tags: ['items'], responses },
        post: { operationId: 'createItem', tags: ['items'], responses },
      },
      '/others/{id}': {
        get: {
          operationId: 'getOther',
          tags: ['items'],
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string', format: 'uuid' },
            },
          ],
          responses: {
            '200': json(
              schemas.length > 1
                ? { $ref: `#/components/schemas/${schemas[1]}` }
                : object,
            ),
          },
        },
      },
    },
    components: {
      schemas: Object.fromEntries(schemas.map((name) => [name, object])),
    },
  };
};

const ANGULAR_ERROR_IMPORT =
  /import type \{[^}]*\bHttpErrorResponse\b[^}]*\} from '@angular\/common\/http'/;

/** A custom mutator whose name holds that of the helper type. */
const namedLikeTheHelper = (moreParameters = '') =>
  `export const external$HttpErrorResponseWithBody = <T>(config: { url: string; method: string; signal?: AbortSignal }${moreParameters}): Promise<T> => Promise.resolve(config as T);\n`;

describe('the generated error type of angular-query (#4939)', () => {
  let workspace: string;

  beforeEach(async () => {
    // Inside `tests`, where the generated imports resolve.
    workspace = await mkdtemp(
      path.resolve(import.meta.dirname, '../../../tests/.orval-query-error-'),
    );
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** Generates the client and returns the code of each file by its path. */
  const generate = async (target: OpenApiDocument, output: OutputOptions) => {
    await generateSpec(
      workspace,
      await normalizeOptions(
        {
          input: { target },
          output: {
            target: './out/api.ts',
            client: 'angular-query',
            ...output,
          },
        },
        workspace,
      ),
    );
    const names = await readdir(path.join(workspace, 'out'), {
      recursive: true,
    });
    const files = names
      .filter((name) => name.endsWith('.ts'))
      .map((name) => path.join('out', name));
    return Object.fromEntries(
      await Promise.all(
        files.map(async (file) => [
          file,
          await readFile(path.join(workspace, file), 'utf8'),
        ]),
      ),
    ) as Record<string, string>;
  };

  const check = (files: Record<string, string>) =>
    typeCheck(files, {
      cwd: workspace,
      compilerOptions: {
        strict: true,
        noUnusedLocals: true,
        declaration: true,
        isolatedModules: true,
        skipLibCheck: true,
        types: ['node'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        target: 'ES2022',
      },
    });

  const code = (files: Record<string, string>) =>
    Object.values(files).join('\n');

  const count = (files: Record<string, string>, pattern: RegExp) =>
    Object.values(files).map(
      (content) => content.match(new RegExp(pattern, 'g'))?.length ?? 0,
    );

  const modes = ['single', 'split', 'tags', 'tags-split'] as const;

  it.each(modes)(
    'declares the type once per file, with a type import, in %s mode',
    async (mode) => {
      const files = await generate(spec(), { mode });

      expect(code(files)).toMatch(ANGULAR_ERROR_IMPORT);
      expect(code(files)).toContain(
        'interface $HttpErrorResponseWithBody<TBody> extends HttpErrorResponse {',
      );
      expect(
        Math.max(...count(files, /interface \$HttpErrorResponseWithBody/)),
      ).toBe(1);
      expect(check(files)).toEqual([]);
    },
  );

  // Each name is a component schema, so the Angular import needs another one.
  it.each(
    [
      ['HttpErrorResponse'],
      ['HttpErrorResponse', 'AngularHttpErrorResponse'],
      ['Omit'],
    ].flatMap((schemas) =>
      modes.flatMap((mode) =>
        [undefined, './out/model'].map((dir) => ({ schemas, mode, dir })),
      ),
    ),
  )(
    'compiles next to the schemas $schemas in $mode mode with schemas $dir',
    async ({ schemas, mode, dir }) => {
      const files = await generate(spec(...schemas), { mode, schemas: dir });

      expect(check(files)).toEqual([]);
    },
  );

  it.each(['angular-query', 'vue-query'] as const)(
    'ignores a %s mutator with the name of the helper in it',
    async (client) => {
      // With Axios, vue-query also passes request options.
      const options = client === 'vue-query' ? ', _options?: unknown' : '';
      const mutator = namedLikeTheHelper(options);
      await writeFile(path.join(workspace, 'mutator.ts'), mutator);

      const files = await generate(spec(), {
        client,
        httpClient: client === 'vue-query' ? 'axios' : 'angular',
        override: {
          mutator: {
            path: './mutator.ts',
            name: 'external$HttpErrorResponseWithBody',
          },
        },
      });

      expect(code(files)).not.toMatch(ANGULAR_ERROR_IMPORT);
      expect(code(files)).not.toContain('interface $HttpErrorResponseWithBody');
      expect(check({ ...files, 'mutator.ts': mutator })).toEqual([]);
    },
  );

  it('declares one helper next to such a mutator of another operation', async () => {
    const mutator = namedLikeTheHelper();
    await writeFile(path.join(workspace, 'mutator.ts'), mutator);

    const files = await generate(spec(), {
      override: {
        operations: {
          getOther: {
            mutator: {
              path: './mutator.ts',
              name: 'external$HttpErrorResponseWithBody',
            },
          },
        },
      },
    });

    expect(count(files, /interface \$\w*HttpErrorResponseWithBody/)).toEqual([
      1,
    ]);
    expect(check({ ...files, 'mutator.ts': mutator })).toEqual([]);
  });

  it('imports nothing for the error of operations without hooks', async () => {
    const files = await generate(spec(), {
      override: {
        query: { useQuery: false, useMutation: false },
        formatType: { uuid: { type: '{ HttpErrorResponse: string }' } },
      },
    });

    expect(code(files)).not.toMatch(ANGULAR_ERROR_IMPORT);
    expect(check(files)).toEqual([]);
  });
});
