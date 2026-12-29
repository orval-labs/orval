import { execFile } from 'node:child_process';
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
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

const PLUGIN = path.join(import.meta.dirname, 'bun.ts');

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

const MAIN = `import { getShowPetByIdUrl, type Pet } from './pets.openapi.yaml';
const pet: Pet = { name: 'Tom' };
if (import.meta.main) console.log(getShowPetByIdUrl(pet.name));
`;

describe('orval/bun', () => {
  let workspace: string;

  const write = async (file: string, content: string) => {
    const filePath = path.join(workspace, file);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
  };

  const writeConfig = (output: object) =>
    write(
      'orval.config.mjs',
      `export default ${JSON.stringify({
        pets: {
          input: './pets.openapi.yaml',
          output: {
            client: 'fetch',
            baseUrl: 'https://api.example.com',
            contentMapper: { schemas: true, client: true },
            ...output,
          },
        },
      })};\n`,
    );

  const writePreload = (options: object = {}) =>
    write(
      'preload.ts',
      `import { plugin } from 'bun';
import orval from ${JSON.stringify(PLUGIN)};
plugin(orval(${JSON.stringify(options)}));
`,
    );

  // The tests run in Node.js, so Bun is started for each of them.
  const bun = (args: string[], cwd = workspace) =>
    promisify(execFile)('bun', args, { cwd });

  beforeEach(async () => {
    workspace = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'orval-bun-')),
    );
    await write('pets.openapi.yaml', SPEC);
    await write('main.ts', MAIN);
    await writeConfig({});
    await writePreload();
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('serves the client of the spec to a program', async () => {
    const { stdout } = await bun(['--preload', './preload.ts', 'main.ts']);

    expect(stdout.trim()).toBe('https://api.example.com/pets/Tom');
  });

  it('serves the client of the spec to `bun test`', async () => {
    await write('bunfig.toml', '[test]\npreload = ["./preload.ts"]\n');
    await write(
      'main.test.ts',
      `import { expect, test } from 'bun:test';
import { getShowPetByIdUrl } from './pets.openapi.yaml';
test('url', () => {
  expect(getShowPetByIdUrl('1')).toBe('https://api.example.com/pets/1');
});
`,
    );

    const { stderr } = await bun(['test']);

    expect(stderr).toContain('1 pass');
  });

  it('reads the options', async () => {
    await write('pets.api.yaml', SPEC);
    await write(
      'config/orval.config.mjs',
      `const pets = (baseUrl) => ({
  input: '../pets.api.yaml',
  output: { client: 'fetch', baseUrl, contentMapper: { schemas: true, client: true } },
});
export default { a: pets('https://a.example.com'), b: pets('https://b.example.com') };
`,
    );
    await write('main.ts', MAIN.replace('.openapi.yaml', '.api.yaml'));
    await writePreload({
      configPath: './config/orval.config.mjs',
      project: 'b',
      extensions: ['.api.yaml'],
    });

    const { stdout } = await bun(['--preload', './preload.ts', 'main.ts']);

    expect(stdout.trim()).toBe('https://b.example.com/pets/Tom');
  });

  it('bundles an MCP server that runs without the spec', async () => {
    for (const name of ['zod', '@modelcontextprotocol/server']) {
      const link = path.join(workspace, 'node_modules', name);
      await mkdir(path.dirname(link), { recursive: true });
      await symlink(
        path.resolve(
          import.meta.dirname,
          '../../../../tests/node_modules',
          name,
        ),
        link,
        'junction',
      );
    }
    // The skills make the module await at its top level.
    await write(
      'skills/pets/SKILL.md',
      '---\nname: pets\ndescription: Find a pet\n---\n# Pets\n',
    );
    await writeConfig({
      client: 'mcp',
      override: { mcp: { skills: { path: './skills' } } },
    });
    await write(
      'main.ts',
      `import { createMcpHandler } from '@modelcontextprotocol/server';
import { createMcpServer } from './pets.openapi.yaml';
const handler = createMcpHandler(() => createMcpServer().server);
if (import.meta.main) {
  const response = await handler.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    }),
  );
  console.log(await response.text());
}
`,
    );
    await write(
      'build.ts',
      `import orval from ${JSON.stringify(PLUGIN)};
await Bun.build({
  entrypoints: ['./main.ts'],
  outdir: './dist',
  target: 'bun',
  plugins: [orval()],
});
`,
    );

    const served = await bun(['--preload', './preload.ts', 'main.ts']);
    expect(served.stdout).toContain('"name":"showPetById"');

    await bun(['build.ts']);
    for (const file of ['pets.openapi.yaml', 'orval.config.mjs', 'skills']) {
      await rm(path.join(workspace, file), { recursive: true });
    }
    const bundled = await bun(['main.js'], path.join(workspace, 'dist'));
    expect(bundled.stdout).toContain('"name":"showPetById"');
  });

  it('fails for a spec whose project does not serve the client', async () => {
    await writeConfig({
      target: './api.ts',
      contentMapper: { schemas: true },
    });

    await expect(
      bun(['--preload', './preload.ts', 'main.ts']),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        '[orval] Project pets does not set `output.contentMapper.client`',
      ) as string,
    });
  });
});
