import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createServer, normalizePath, type ViteDevServer } from 'vite';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import orval from './vite';

const SPEC = `openapi: 3.1.0
info: { title: Pets, version: 1.0.0 }
paths:
  /pets/{petId}:
    get:
      operationId: showPetById
      parameters:
        - { name: petId, in: path, required: true, schema: { type: string } }
      responses:
        '200':
          description: A pet
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Pet' }
components:
  schemas:
    Pet:
      type: object
      required: [name]
      properties:
        name: { type: string }
`;

describe('orval/vite', () => {
  let workspace: string;
  let server: ViteDevServer | undefined;

  const writeConfig = (
    contentMapper: Record<string, boolean>,
    client = 'fetch',
  ) =>
    writeFile(
      path.join(workspace, 'orval.config.mjs'),
      `export default ${JSON.stringify({
        pets: {
          input: './pets.openapi.yaml',
          output: {
            client,
            baseUrl: 'https://api.example.com',
            ...(contentMapper.client ? {} : { target: './api.ts' }),
            contentMapper,
          },
        },
      })};\n`,
    );

  const load = async () => {
    server = await createServer({
      root: workspace,
      configFile: false,
      logLevel: 'silent',
      server: { middlewareMode: true, ws: false },
      plugins: [orval()],
    });
    return server.ssrLoadModule('./main.ts');
  };

  beforeEach(async () => {
    workspace = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'orval-vite-')),
    );
    await writeFile(path.join(workspace, 'pets.openapi.yaml'), SPEC);
    await writeFile(
      path.join(workspace, 'main.ts'),
      "export { showPetById } from './pets.openapi.yaml';\n",
    );
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.unstubAllGlobals();
    await rm(workspace, { recursive: true, force: true });
  });

  it('serves the client of the spec', async () => {
    await writeConfig({ schemas: true, client: true });
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ name: 'Tom' }), {
          headers: { 'content-type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetch);

    const { showPetById } = (await load()) as {
      showPetById: (
        petId: string,
      ) => Promise<{ data: unknown; status: number }>;
    };
    const response = await showPetById('1');

    expect(fetch).toHaveBeenCalledWith(
      'https://api.example.com/pets/1',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(response).toMatchObject({ status: 200, data: { name: 'Tom' } });
  });

  it('serves the axios client of the spec', async () => {
    await mkdir(path.join(workspace, 'node_modules'));
    await symlink(
      path.resolve(import.meta.dirname, '../../../../tests/node_modules/axios'),
      path.join(workspace, 'node_modules/axios'),
      'junction',
    );
    await writeConfig({ schemas: true, client: true }, 'axios');
    await writeFile(
      path.join(workspace, 'main.ts'),
      "export { getPets } from './pets.openapi.yaml';\n",
    );

    const { getPets } = (await load()) as {
      getPets: (instance: { get: (url: string) => Promise<unknown> }) => {
        showPetById: (petId: string) => Promise<{ data: unknown }>;
      };
    };
    const get = vi.fn(async () => ({ data: { name: 'Tom' } }));
    const response = await getPets({ get }).showPetById('1');

    expect(get).toHaveBeenCalledWith(
      'https://api.example.com/pets/1',
      undefined,
    );
    expect(response.data).toEqual({ name: 'Tom' });
  });

  it('serves the schemas of the spec', async () => {
    await mkdir(path.join(workspace, 'node_modules'));
    await symlink(
      path.resolve(import.meta.dirname, '../../../../tests/node_modules/zod'),
      path.join(workspace, 'node_modules/zod'),
      'junction',
    );
    await writeFile(
      path.join(workspace, 'orval.config.mjs'),
      `export default ${JSON.stringify({
        pets: {
          input: './pets.openapi.yaml',
          output: {
            client: 'zod',
            contentMapper: { schemas: true, client: true },
            override: { zod: { generateReusableSchemas: true } },
          },
        },
      })};\n`,
    );
    await writeFile(
      path.join(workspace, 'main.ts'),
      "export { ShowPetByIdResponse } from './pets.openapi.yaml';\n",
    );

    const { ShowPetByIdResponse } = (await load()) as {
      ShowPetByIdResponse: {
        safeParse: (value: unknown) => { success: boolean };
      };
    };

    expect(ShowPetByIdResponse.safeParse({ name: 'Tom' }).success).toBe(true);
    expect(ShowPetByIdResponse.safeParse({ name: 1 }).success).toBe(false);
  });

  it('serves an MCP server that calls the API', async () => {
    await mkdir(path.join(workspace, 'node_modules/@modelcontextprotocol'), {
      recursive: true,
    });
    for (const name of ['zod', '@modelcontextprotocol/server']) {
      await symlink(
        path.resolve(
          import.meta.dirname,
          '../../../../tests/node_modules',
          name,
        ),
        path.join(workspace, 'node_modules', name),
        'junction',
      );
    }
    await mkdir(path.join(workspace, 'skills/pets'), { recursive: true });
    const skillFile = path.join(workspace, 'skills/pets/SKILL.md');
    await writeFile(
      skillFile,
      '---\nname: pets\ndescription: Find a pet\n---\n# Pets\n',
    );
    await writeFile(
      path.join(workspace, 'orval.config.mjs'),
      `export default ${JSON.stringify({
        pets: {
          input: './pets.openapi.yaml',
          output: {
            client: 'mcp',
            baseUrl: 'https://api.example.com',
            contentMapper: { schemas: true, client: true },
            override: { mcp: { skills: { path: './skills' } } },
          },
        },
      })};\n`,
    );
    await writeFile(
      path.join(workspace, 'main.ts'),
      `import { createMcpHandler } from '@modelcontextprotocol/server';
import { createMcpServer } from './pets.openapi.yaml';
const handler = createMcpHandler(() => createMcpServer({ headers: { 'x-token': 'secret' } }).server);
export const call = async (method: string, params: object) => {
  const response = await handler.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  );
  return response.text();
};
`,
    );
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ name: 'Tom' })),
    );
    vi.stubGlobal('fetch', fetch);

    const { call } = (await load()) as {
      call: (method: string, params: object) => Promise<string>;
    };

    expect(await call('tools/list', {})).toContain('"name":"showPetById"');
    expect(
      await call('tools/call', {
        name: 'showPetById',
        arguments: { pathParams: { petId: '1' } },
      }),
    ).toContain('"structuredContent":{"name":"Tom"}');
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.example.com/pets/1');
    expect(new Headers(init.headers).get('x-token')).toBe('secret');

    const [module] =
      server?.moduleGraph
        .getModulesByFile(normalizePath(skillFile))
        ?.values() ?? [];
    expect(module).toBeDefined();
  });

  it('serves the mocks of the spec', async () => {
    // A custom generator, as its mocks import no package.
    await writeFile(
      path.join(workspace, 'orval.config.mjs'),
      `const mock = ({ operationName }) => ({
  imports: [],
  implementation: {
    function: \`export const \${operationName}Mock = () => ({ name: 'Tom' });\\n\`,
    handler: '',
    handlerName: '',
  },
});
export default {
  pets: {
    input: './pets.openapi.yaml',
    output: {
      client: 'fetch',
      mock,
      contentMapper: { schemas: true, client: true, mock: true },
    },
  },
};
`,
    );
    await writeFile(
      path.join(workspace, 'main.ts'),
      "export { showPetByIdMock } from './pets.openapi.yaml';\n",
    );

    const { showPetByIdMock } = (await load()) as {
      showPetByIdMock: () => unknown;
    };

    expect(showPetByIdMock()).toEqual({ name: 'Tom' });
  });

  it('fails for a spec whose project does not serve the client', async () => {
    await writeConfig({ schemas: true });

    await expect(load()).rejects.toThrow(
      /\[orval\] Project pets does not set `output.contentMapper.client`/,
    );
  });
});
