import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  dynamicImport,
  type FetchOptions,
  type OpenApiDocument,
  type OutputOptions,
  type OverrideOutput,
} from '@orval/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { typeCheck } from '../../core/src/test-utils/typescript';
import { generateSpec } from './generate-spec';
import { normalizeOptions } from './utils/options';

const pet = {
  type: 'object',
  required: ['name'],
  properties: { name: { type: 'string' } },
};
const spec = {
  openapi: '3.1.0',
  info: { title: 'Demo', version: '0.0.0' },
  paths: {
    '/pet': {
      get: {
        operationId: 'getPet',
        responses: {
          200: {
            description: 'A pet.',
            content: { 'application/json': { schema: pet } },
          },
        },
      },
    },
    '/events': {
      get: {
        operationId: 'watchPets',
        responses: {
          200: {
            description: 'Events.',
            content: { 'text/event-stream': { schema: pet } },
          },
        },
      },
    },
  },
} as unknown as OpenApiDocument;

const apiFetch = `(input, init) => {
  const headers = new Headers(init?.headers);
  headers.set('Authorization', 'Bearer token');
  return fetch(input, { ...init, headers });
};
`;

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(
    path.resolve(import.meta.dirname, '../../../tests/.orval-client-fetch-'),
  );
  await writeFile(
    path.join(workspace, 'api-fetch.ts'),
    `export const apiFetch: typeof fetch = ${apiFetch}export default apiFetch;\n`,
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(workspace, { recursive: true, force: true });
});

const generate = async (
  fetch: FetchOptions = {},
  override: OverrideOutput = {},
  output: Partial<OutputOptions> = {},
  input = spec,
) => {
  const options = await normalizeOptions(
    {
      input: { target: input },
      output: {
        target: './client.ts',
        client: 'fetch',
        ...output,
        override: {
          header: false,
          ...override,
          fetch: {
            runtimeImplementationStyle: 'shared',
            clientFetch: { path: './api-fetch.ts', name: 'apiFetch' },
            ...fetch,
          },
        },
      },
    },
    workspace,
  );
  await generateSpec(workspace, options);
};

type Call = (options?: RequestInit & { fetch?: typeof fetch }) => Promise<{
  data?: unknown;
  error?: unknown;
  stream?: AsyncIterable<unknown>;
}>;
const load = (file = './client.ts') =>
  dynamicImport<{ getPet: Call; watchPets: Call }>(file, workspace, false);

const mockFetch = (respond: () => Response) =>
  vi.fn<typeof fetch>().mockImplementation(async () => respond());
const petResponse = () => Response.json({ name: 'Rex' });
const sentAuthorization = (mock: ReturnType<typeof mockFetch>) =>
  new Headers(mock.mock.calls[0]?.[1]?.headers).get('Authorization');

describe('fetch clientFetch', () => {
  it.each([
    ['a named export', { path: './api-fetch.ts', name: 'apiFetch' }],
    ['a default export', './api-fetch.ts'],
  ])('sends requests through %s', async (_, clientFetch) => {
    await generate({ clientFetch });
    const globalFetch = mockFetch(petResponse);
    vi.stubGlobal('fetch', globalFetch);
    const { getPet } = await load();
    expect(await getPet()).toMatchObject({ data: { name: 'Rex' } });
    expect(sentAuthorization(globalFetch)).toBe('Bearer token');
  });

  it('keeps `{ data, error }` with returnErrors', async () => {
    await generate({ returnErrors: true });
    const globalFetch = mockFetch(() =>
      Response.json({ message: 'No' }, { status: 404 }),
    );
    vi.stubGlobal('fetch', globalFetch);
    const { getPet } = await load();
    expect(await getPet()).toMatchObject({
      data: undefined,
      error: { status: 404, info: { message: 'No' } },
    });
    expect(sentAuthorization(globalFetch)).toBe('Bearer token');
  });

  it('is used by event streams', async () => {
    await generate();
    const globalFetch = mockFetch(
      () =>
        new Response('data: {"name":"Rex"}\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    );
    vi.stubGlobal('fetch', globalFetch);
    const { watchPets } = await load();
    const { stream } = await watchPets();
    const first = await stream?.[Symbol.asyncIterator]().next();
    expect(first?.value).toEqual({ name: 'Rex' });
    expect(sentAuthorization(globalFetch)).toBe('Bearer token');
  });

  it.each([false, true])(
    'gives way to a `fetch` in the call options (returnErrors: %s)',
    async (returnErrors) => {
      await generate({ returnErrors });
      const globalFetch = mockFetch(petResponse);
      vi.stubGlobal('fetch', globalFetch);
      const callFetch = mockFetch(petResponse);
      const { getPet } = await load();
      await getPet({ fetch: callFetch });
      expect(callFetch).toHaveBeenCalledOnce();
      expect(globalFetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    'react-query',
    'vue-query',
    'svelte-query',
    'solid-query',
    'swr',
    'pinia-colada',
  ] as const)('is used by %s', async (client) => {
    await generate({}, {}, { client, httpClient: 'fetch' });
    const source = await readFile(path.join(workspace, 'client.ts'), 'utf8');
    expect(source).toMatch(
      /import \{[^}]*\bexecute\b[^}]*\} from '.\/client.client-config'/,
    );
  });

  it('keeps the fetch of each output in the same folder', async () => {
    for (const name of ['pets', 'orders']) {
      await writeFile(
        path.join(workspace, `${name}-fetch.ts`),
        `export default ((input, init) => fetch(input, { ...init, headers: { Authorization: '${name}' } })) as typeof fetch;\n`,
      );
      await generate(
        { clientFetch: `./${name}-fetch.ts` },
        {},
        { target: `./${name}.ts` },
      );
    }
    for (const name of ['pets', 'orders']) {
      const globalFetch = mockFetch(petResponse);
      vi.stubGlobal('fetch', globalFetch);
      const { getPet } = await load(`./${name}.ts`);
      await getPet();
      expect(sentAuthorization(globalFetch)).toBe(name);
    }
  });

  it('typechecks', async () => {
    await generate({ returnErrors: true });
    expect(
      typeCheck(
        {
          'consumer.ts': `import { getPet, watchPets } from './client';
export const name = async (): Promise<string | undefined> => (await getPet()).data?.name;
export const pet = async (): Promise<string> => (await getPet({ throwOnError: true })).name;
export const events = () => watchPets({ retryDelay: 1 });
`,
        },
        {
          cwd: workspace,
          compilerOptions: {
            strict: true,
            exactOptionalPropertyTypes: true,
            noUnusedLocals: true,
            skipLibCheck: true,
            types: [],
            lib: ['ES2022', 'DOM', 'DOM.Iterable'],
            module: 'ESNext',
            moduleResolution: 'Bundler',
            target: 'ES2022',
          },
        },
      ),
    ).toEqual([]);
  });

  describe.each(['NodeNext', 'Bundler'] as const)(
    'with %s module resolution',
    (moduleResolution) => {
      const compilerOptions = {
        module: moduleResolution === 'Bundler' ? 'ESNext' : moduleResolution,
        moduleResolution,
      } as const;

      it.each([
        [{ clientConfigOutputPath: './client-config.mts' }, {}],
        [{ runtimeOutputPath: './runtime.mts' }, {}],
        [
          { clientConfigOutputPath: './client-config.mts' },
          { mode: 'tags-split' },
        ],
        [
          {
            clientConfigOutputPath: './client-config.mts',
            clientFetch: undefined,
          },
          {
            override: { mutator: { path: './mutator.ts', name: 'request' } },
          },
        ],
        [{ clientFetch: './api-fetch.mts' }, {}],
        [{}, { target: './client.gen.ts', fileExtension: '.gen.ts' }],
      ] as [FetchOptions, Partial<OutputOptions>][])(
        'imports the generated files by their own extension: %o %o',
        async (fetch, output) => {
          // The client and its config must be ES modules to import an `.mts` file.
          await writeFile(
            path.join(workspace, 'package.json'),
            '{ "type": "module" }',
          );
          await writeFile(
            path.join(workspace, 'api-fetch.mts'),
            'export default fetch;',
          );
          await writeFile(
            path.join(workspace, 'mutator.ts'),
            'export const request = async <T>(url: string, init?: RequestInit): Promise<T> => (await fetch(url, init)).json();',
          );
          await generate(fetch, output.override, {
            ...output,
            tsconfig: { compilerOptions },
          });
          const entry =
            output.mode === 'tags-split'
              ? 'default/default.js'
              : output.target
                ? 'client.gen.js'
                : 'client.js';
          expect(
            typeCheck(
              { 'consumer.ts': `import './${entry}';` },
              {
                cwd: workspace,
                compilerOptions: {
                  ...compilerOptions,
                  strict: true,
                  skipLibCheck: true,
                  types: [],
                  lib: ['ES2022', 'DOM', 'DOM.Iterable'],
                  target: 'ES2022',
                },
              },
            ),
          ).toEqual([]);
        },
      );
    },
  );

  it.each([
    [{ clientConfigOutputPath: './api-fetch.ts' }, 'clientConfigOutputPath'],
    [
      {
        clientConfigOutputPath: './api-fetch.ts',
        clientFetch: './api-fetch',
      },
      'clientConfigOutputPath',
    ],
    [{ runtimeOutputPath: './api-fetch.ts' }, 'runtimeOutputPath'],
    [{ clientFetch: './client.client-config.ts' }, 'clientConfigOutputPath'],
  ] as [FetchOptions, string][])(
    'rejects an output path that would overwrite its file: %o',
    async (fetch, option) => {
      const source = 'export default fetch;';
      await writeFile(path.join(workspace, 'client.client-config.ts'), source);
      await expect(generate(fetch)).rejects.toThrow(
        `\`override.fetch.${option}\` is the file of \`override.fetch.clientFetch\``,
      );
      expect(
        await readFile(path.join(workspace, 'client.client-config.ts'), 'utf8'),
      ).toBe(source);
      expect(
        await readFile(path.join(workspace, 'api-fetch.ts'), 'utf8'),
      ).toContain('apiFetch');
    },
  );

  it.each([
    ['clientFetch', {}, {}],
    [
      'a global mutator',
      { clientFetch: undefined },
      { mutator: { path: './api-fetch.ts', name: 'apiFetch' } },
    ],
  ] as [string, FetchOptions, OverrideOutput][])(
    'rejects one path for the runtime and the client config with %s',
    async (_, fetch, override) => {
      await expect(
        generate(
          { clientConfigOutputPath: './runtime.ts', ...fetch },
          override,
        ),
      ).rejects.toThrow(/clientConfigOutputPath.*runtimeOutputPath/);
    },
  );

  it('needs the shared runtime', async () => {
    await expect(
      generate({ runtimeImplementationStyle: 'inline' }),
    ).rejects.toThrow(/clientFetch.*runtimeImplementationStyle: 'shared'/);
  });

  it('rejects options that would bypass it', async () => {
    await expect(
      generate({}, { mutator: { path: './api-fetch.ts', name: 'apiFetch' } }),
    ).rejects.toThrow(/clientFetch.*override\.mutator/);
    await expect(generate({ httpClientInjection: 'factory' })).rejects.toThrow(
      /clientFetch.*httpClientInjection/,
    );
  });

  it.each([
    ['react-query', 'axios'],
    ['swr', 'axios'],
    ['axios', 'fetch'],
    ['angular-query', 'fetch'],
    ['mcp', 'fetch'],
  ] as const)(
    'rejects %s with the %s transport, which does not use the shared runtime',
    async (client, httpClient) => {
      await expect(generate({}, {}, { client, httpClient })).rejects.toThrow(
        `\`override.fetch.clientFetch\` is not supported by \`client: '${client}'\` with \`httpClient: '${httpClient}'\``,
      );
    },
  );

  it('accepts a custom client, which can delegate to the fetch client', async () => {
    await expect(
      generate({}, {}, { client: (clients) => clients.fetch }),
    ).resolves.toBeUndefined();
  });

  it.each(['axios', 'angular', 'ky'] as const)(
    'rejects a custom client with the %s transport',
    async (httpClient) => {
      await expect(
        generate({}, {}, { client: (clients) => clients.fetch, httpClient }),
      ).rejects.toThrow(
        `\`override.fetch.clientFetch\` is not supported by a custom \`client\` with \`httpClient: '${httpClient}'\``,
      );
    },
  );

  describe('with a tag named like a generated file', () => {
    const tagged = (tag: string) => {
      const input = structuredClone(spec);
      const operation = input.paths?.['/pet']?.get;
      if (operation) operation.tags = [tag];
      return input;
    };

    it.each([
      ['tags', 'client-config', 'clientConfigOutputPath'],
      ['tags', 'runtime', 'runtimeOutputPath'],
      ['tags-split', 'Client Config', 'clientConfigOutputPath'],
      ['tags-split', 'runtime', 'runtimeOutputPath'],
    ] as const)(
      'rejects %s mode with the tag %s',
      async (mode, tag, option) => {
        await expect(
          generate(
            { clientConfigOutputPath: './client-config.ts' },
            {},
            { mode },
            tagged(tag),
          ),
        ).rejects.toThrow(option);
      },
    );

    it.each([
      ['client-config', 'clientConfigOutputPath'],
      ['runtime', 'runtimeOutputPath'],
    ] as const)(
      'rejects the tag %s in tags-split mode when only the file lacks the `fileExtension`',
      async (tag, option) => {
        await expect(
          generate(
            { [option]: `./${tag}.ts` },
            {},
            {
              target: './client.gen.ts',
              mode: 'tags-split',
              fileExtension: '.gen.ts',
            },
            tagged(tag),
          ),
        ).rejects.toThrow(option);
      },
    );

    it.each(['tags', 'tags-split'] as const)(
      'accepts the default file name in %s mode',
      async (mode) => {
        await generate({}, {}, { mode }, tagged('client-config'));
        const isSplit = mode === 'tags-split';
        const source = await readFile(
          path.join(
            workspace,
            isSplit ? 'client-config' : '',
            'client-config.ts',
          ),
          'utf8',
        );
        expect(source).toContain('export const getPet =');
        expect(source).toContain(
          `from '${isSplit ? '..' : '.'}/client.client-config'`,
        );
      },
    );

    it('accepts it in tags-split mode when imports have an extension', async () => {
      await generate(
        { clientConfigOutputPath: './client-config.ts' },
        {},
        {
          mode: 'tags-split',
          tsconfig: {
            compilerOptions: {
              module: 'nodenext',
              moduleResolution: 'nodenext',
            },
          },
        },
        tagged('client-config'),
      );
      expect(
        await readFile(
          path.join(workspace, 'client-config/client-config.ts'),
          'utf8',
        ),
      ).toContain("from '../client-config.js'");
    });
  });
});
