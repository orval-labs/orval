import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  createGeneratedFileCheck,
  getWarningCount,
  type GlobalOptions,
  type HooksOptions,
  type InputOptions,
  noopReporter,
  type OutputOptions,
  withGeneratedFileCheck,
  withReporter,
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
import { logger } from './logger';
import { normalizeOptions } from './utils';

const SPEC = `openapi: 3.1.0
info: { title: Pets, version: 1.0.0 }
paths:
  /pets:
    get:
      operationId: listPets
      responses:
        '200':
          description: The pets
          content:
            application/json:
              schema: { $ref: './pet.yaml' }
`;
const PET = `type: object
properties:
  name: { type: string }
`;

interface Project {
  input?: Partial<InputOptions>;
  output?: Partial<OutputOptions>;
  hooks?: Partial<HooksOptions>;
  global?: GlobalOptions;
  name?: string;
}

describe('output.skipIfUnchanged', () => {
  let workspace: string;

  const file = (name: string) => path.join(workspace, name);
  const write = (name: string, content: string) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
  };

  /** Generates and resolves to whether the run was skipped. */
  const run = async (
    { input, output, hooks, global, name }: Project = {},
    reporter = noopReporter,
  ) => {
    const options = await normalizeOptions(
      {
        input: {
          target: './spec.yaml',
          parserOptions: { externalRefs: { allow: ['*'] } },
          ...input,
        },
        output: {
          target: './gen/pets.ts',
          schemas: './gen/model',
          client: 'fetch',
          skipIfUnchanged: true,
          ...output,
        },
        hooks,
      },
      workspace,
      global,
    );
    const info = vi.spyOn(logger, 'info');
    try {
      await withReporter(reporter, () =>
        generateSpec(workspace, options, name),
      );
      return info.mock.calls.some(([message]) =>
        String(message).startsWith('Nothing changed'),
      );
    } finally {
      info.mockRestore();
    }
  };

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(os.tmpdir(), 'orval-skip-'));
    fs.mkdirSync(file('node_modules'));
    write('package.json', '{}');
    write('spec.yaml', SPEC);
    write('pet.yaml', PET);
    write(
      'mutator.ts',
      'export const request = <T>(url: string, options: RequestInit): Promise<T> => fetch(url, options).then((r) => r.json());\n',
    );
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });

  it('is off by default', async () => {
    const project = { output: { skipIfUnchanged: undefined } };
    await run(project);
    expect(await run(project)).toBe(false);
    expect(fs.existsSync(file('node_modules/.cache'))).toBe(false);
  });

  it.each<[string, Project]>([
    [
      'a split client with mocks',
      { output: { mode: 'tags-split', mock: true } },
    ],
    [
      'zod schemas',
      { output: { schemas: { path: './gen/model', type: 'zod' } } },
    ],
    ['clean', { output: { clean: true } }],
    [
      'a workspace barrel',
      {
        output: { workspace: './gen', target: './pets.ts', schemas: './model' },
      },
    ],
    ['prettier', { output: { formatter: 'prettier' } }],
    [
      'a regular expression in the filters',
      { input: { filters: { tags: [/pets/], mode: 'exclude' } } },
    ],
    ['hono', { output: { client: 'hono', schemas: undefined } }],
    ['mcp', { output: { client: 'mcp', schemas: undefined } }],
  ])('skips the second run with %s', async (_, project) => {
    expect(await run(project)).toBe(false);
    expect(await run(project)).toBe(true);
  });

  it('compares option strings by content, not by how they are stored', async () => {
    // Cut from a string with a dash outside Latin-1, V8 keeps it as UTF-16.
    const wide = '— https://api.example.com/v1'.slice(2);
    await run({ output: { baseUrl: wide } });
    expect(
      await run({ output: { baseUrl: 'https://api.example.com/v1' } }),
    ).toBe(true);
  });

  it('skips when the same options are used again, as in watch mode', async () => {
    const options = await normalizeOptions(
      {
        input: './pet-spec.yaml',
        output: { target: './gen/pets.ts', mock: true, skipIfUnchanged: true },
      },
      workspace,
    );
    write('pet-spec.yaml', SPEC.replace("$ref: './pet.yaml'", 'type: string'));
    await generateSpec(workspace, options);
    const info = vi.spyOn(logger, 'info');
    await generateSpec(workspace, options);
    expect(info).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('Nothing changed'),
    );
    info.mockRestore();
  });

  it('skips when a file is saved without changing it', async () => {
    await run();
    fs.utimesSync(file('spec.yaml'), 1, 1);
    expect(await run()).toBe(true);
  });

  const mutator = {
    override: { mutator: { path: './mutator.ts', name: 'request' } },
  };

  it.each<[string, () => void, Project?]>([
    [
      'the spec',
      () => write('spec.yaml', SPEC.replace('The pets', 'All pets')),
    ],
    [
      'a file the spec references',
      () => write('pet.yaml', PET.replace('name', 'nick')),
    ],
    [
      'a mutator',
      () => fs.appendFileSync(file('mutator.ts'), '// edited\n'),
      { output: mutator },
    ],
    [
      'the package.json',
      () => write('package.json', '{"type":"module"}'),
      { output: { packageJson: './package.json' } },
    ],
    [
      'the tsconfig',
      () => write('tsconfig.json', '{"compilerOptions":{"strict":true}}'),
    ],
    [
      'a generated file',
      () => fs.appendFileSync(file('gen/pets.ts'), '// edited\n'),
    ],
    ['a removed generated file', () => fs.rmSync(file('gen/pets.ts'))],
    [
      'an added formatter config',
      () => write('.prettierrc', '{"semi":false}'),
      { output: { formatter: 'prettier' } },
    ],
  ])('generates again after a change to %s', async (_, change, project) => {
    await run(project);
    expect(await run(project)).toBe(true);

    change();
    expect(await run(project)).toBe(false);
    expect(await run(project)).toBe(true);
  });

  const filter = (tag: RegExp): Project => ({
    input: { filters: { tags: [tag], mode: 'exclude' } },
  });

  it.each<[string, Project, Project]>([
    ['an option', {}, { output: { headers: true } }],
    ['a regular expression', filter(/pets/), filter(/cats/)],
    ['a CLI flag', {}, { global: { mock: true } }],
  ])('generates again with another value for %s', async (_, before, after) => {
    await run(before);
    expect(await run(after)).toBe(false);
    expect(await run(after)).toBe(true);
  });

  it('restores an edited generated file', async () => {
    await run();
    const generated = fs.readFileSync(file('gen/pets.ts'), 'utf8');
    write('gen/pets.ts', 'edited');
    await run();
    expect(fs.readFileSync(file('gen/pets.ts'), 'utf8')).toBe(generated);
  });

  it('prunes the export of another project after its file is removed', async () => {
    const project = (name: string): Project => ({
      name,
      output: {
        workspace: './gen',
        target: `./${name}.ts`,
        schemas: undefined,
      },
    });
    await run(project('cats'));
    await run(project('dogs'));
    await run(project('cats'));
    expect(await run(project('cats'))).toBe(true);
    expect(await run(project('dogs'))).toBe(true);

    fs.rmSync(file('gen/dogs.ts'));
    expect(await run(project('cats'))).toBe(false);
    expect(fs.readFileSync(file('gen/index.ts'), 'utf8')).not.toContain('dogs');
  });

  it.each<[string, Project]>([
    ['a function', { output: { override: { operationName: () => 'pets' } } }],
    [
      'a transformer module',
      { input: { override: { transformer: './transformer.mjs' } } },
    ],
    [
      'a mutator that bundles other files',
      {
        output: {
          override: {
            mutator: { ...mutator.override.mutator, external: ['x'] },
          },
        },
      },
    ],
    ['a hook', { hooks: { afterAllFilesWrite: 'true' } }],
    ['docs', { output: { docs: { out: './docs' } } }],
  ])('always generates with %s', async (_, project) => {
    write('transformer.mjs', 'export default (spec) => spec;\n');
    await run(project);
    expect(await run(project)).toBe(false);
  });

  it('repeats the warnings of the skipped run', async () => {
    const warnings: string[] = [];
    const reporter = {
      ...noopReporter,
      warn: ({ message }: { message: string }) => void warnings.push(message),
    };
    const count = getWarningCount();
    await run({}, reporter);
    const first = warnings.splice(0);
    expect(first).not.toEqual([]);

    expect(await run({}, reporter)).toBe(true);
    expect(warnings).toEqual(first);
    expect(getWarningCount()).toBe(count + first.length * 2);
  });

  it('always generates when the formatter is not installed', async () => {
    vi.stubEnv('PATH', workspace);
    const project: Project = { output: { formatter: 'biome' } };
    await run(project);
    expect(await run(project)).toBe(false);
  });

  it('fails again after a failed run', async () => {
    await run();
    write('spec.yaml', 'openapi: [');
    await expect(run()).rejects.toThrow();
    await expect(run()).rejects.toThrow();
  });

  it('lets the flag override the config', async () => {
    await run();
    expect(await run({ global: { skipIfUnchanged: false } })).toBe(false);
  });

  it('never skips a check for outdated files', async () => {
    await run();
    const check = createGeneratedFileCheck();
    expect(await withGeneratedFileCheck(check, () => run())).toBe(false);
    expect(check.files.size).toBeGreaterThan(0);
  });

  it('generates without a node_modules to keep the cache in', async () => {
    fs.rmdirSync(file('node_modules'));
    await run();
    expect(await run()).toBe(false);
  });
});
