import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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
  /** What the last run logged. */
  let messages: string[];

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
      messages = info.mock.calls.map(([message]) => String(message));
      return messages.some((message) => message.startsWith('Nothing changed'));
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

  const filter = (tag: RegExp | string): Project => ({
    input: { filters: { tags: [tag], mode: 'exclude' } },
  });

  it.each<[string, Project, Project]>([
    ['an option', {}, { output: { headers: true } }],
    ['a regular expression', filter(/pets/), filter(/cats/)],
    ['a string like a regular expression', filter(/pets/), filter('/pets/')],
    ['a CLI flag', {}, { global: { mock: true } }],
  ])('generates again with another value for %s', async (_, before, after) => {
    await run(before);
    expect(await run(after)).toBe(false);
    expect(await run(after)).toBe(true);
  });

  describe('logs why it generates', () => {
    const reasons = () =>
      messages.filter((message) =>
        /^(?:Generating again|Cannot be skipped)/.test(message),
      );
    const shown = (name: string) => path.relative(process.cwd(), file(name));

    it.each<[string, () => void, () => string, Project?]>([
      [
        'an input',
        () => write('pet.yaml', PET.replace('name', 'nick')),
        () => `${shown('pet.yaml')} changed`,
      ],
      [
        'an edited generated file',
        () => fs.appendFileSync(file('gen/pets.ts'), '// edited\n'),
        () => `${shown('gen/pets.ts')} changed`,
      ],
      [
        'a removed generated file',
        () => fs.rmSync(file('gen/pets.ts')),
        () => `${shown('gen/pets.ts')} was removed`,
      ],
      [
        'the tsconfig',
        () => write('tsconfig.json', '{"compilerOptions":{"strict":true}}'),
        () => 'the tsconfig changed',
      ],
      [
        'the package.json',
        () => write('package.json', '{"type":"module"}'),
        () => 'package.json or an installed version changed',
        { output: { packageJson: './package.json' } },
      ],
      [
        'the formatter config',
        () => write('.prettierrc', '{"semi":false}'),
        () => 'the formatter config changed',
        { output: { formatter: 'prettier' } },
      ],
      [
        'a file that clean removes',
        () => write('gen/old.ts', ''),
        () => `${shown('gen/old.ts')} would be removed by clean`,
        { output: { clean: true } },
      ],
    ])('for %s', async (_, change, reason, project) => {
      await run(project);
      expect(reasons()).toEqual([]);

      change();
      await run(project);
      expect(reasons()).toEqual([`Generating again: ${reason()}`]);
    });

    it('for the config', async () => {
      await run();
      await run({ output: { headers: true } });
      expect(reasons()).toEqual([
        'Generating again: the config or a flag changed',
      ]);
    });

    it('for a new Orval version, whatever the record looks like', async () => {
      await run();
      const cache = file('node_modules/.cache/orval');
      const [record] = fs.readdirSync(cache);
      fs.writeFileSync(path.join(cache, record), '{"setup":"old"}');
      await run();
      expect(reasons()).toEqual([
        'Generating again: the Orval version changed',
      ]);
    });

    it('nothing for a record it cannot use', async () => {
      await run();
      const cache = file('node_modules/.cache/orval');
      const [record] = fs.readdirSync(cache);
      for (const content of ['{"fingerprint":{}}', 'null', '{']) {
        fs.writeFileSync(path.join(cache, record), content);
        await run();
      }
      expect(reasons()).toEqual([]);
    });

    it('and that there is more than one change', async () => {
      await run();
      write('pet.yaml', PET.replace('name', 'nick'));
      fs.rmSync(file('gen/pets.ts'));
      await run();
      expect(reasons()).toEqual([
        `Generating again: ${shown('pet.yaml')} changed (and 1 more change)`,
      ]);

      write('pet.yaml', PET);
      fs.rmSync(file('gen'), { recursive: true });
      await run();
      expect(reasons()).toEqual([
        expect.stringMatching(/pet\.yaml changed \(and \d+ more changes\)$/),
      ]);
    });

    it('every time when it can never be skipped', async () => {
      await run({ hooks: { afterAllFilesWrite: 'true' } });
      expect(reasons()).toEqual([
        'Cannot be skipped: hooks.afterAllFilesWrite can do anything',
      ]);
    });

    it('without the URL, which can hold a token', async () => {
      vi.stubGlobal('fetch', (url: string | URL | Request) =>
        Promise.resolve(
          new Response(
            String(url instanceof Request ? url.url : url).includes('pet.yaml')
              ? PET
              : SPEC.replace('./pet.yaml', '#/info'),
          ),
        ),
      );
      try {
        const url = 'https://example.com/spec.yaml?token=secret';
        await run({ input: { target: url } });
        expect(reasons()).toEqual([
          'Cannot be skipped: the spec at a URL can change unnoticed',
        ]);

        const ref = 'https://example.com/pet.yaml?token=secret';
        write('spec.yaml', SPEC.replace('./pet.yaml', ref));
        await run();
        expect(reasons()).toEqual([
          'Cannot be skipped: an external $ref to a URL can change unnoticed',
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    });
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

  it.each([undefined, 'prettier'] as const)(
    'skips projects that share a schemas folder (formatter: %s)',
    async (formatter) => {
      write('dogs.yaml', SPEC.replaceAll('Pets', 'Dogs'));
      const project = (name: string): Project => ({
        name,
        input: { target: `./${name}.yaml` },
        output: { target: `./gen/${name}.ts`, formatter },
      });
      const runBoth = async () => [
        await run(project('spec')),
        await run(project('dogs')),
      ];
      await runBoth();
      // The first project now finds the exports of the second in the barrel.
      await runBoth();
      expect(await runBoth()).toEqual([true, true]);

      // The header of the last project stays, as after a full run.
      const barrel = fs.readFileSync(file('gen/model/index.ts'), 'utf8');
      expect(barrel).toContain('* Dogs');
      write('spec.yaml', SPEC.replace('The pets', 'All pets'));
      expect(await runBoth()).toEqual([false, false]);
      expect(fs.readFileSync(file('gen/model/index.ts'), 'utf8')).toBe(barrel);
      expect(await runBoth()).toEqual([true, true]);
    },
  );

  it('generates again when another project gives a shared schema other content', async () => {
    write('dogs/spec.yaml', SPEC);
    write('dogs/pet.yaml', PET.replace('name', 'breed'));
    const dogs: Project = {
      name: 'dogs',
      input: { target: './dogs/spec.yaml' },
      output: { target: './gen/dogs.ts' },
    };
    for (let i = 0; i < 3; i++) {
      expect(await run()).toBe(false);
      expect(await run(dogs)).toBe(false);
    }
  });

  it('removes a file that clean would remove', async () => {
    const project = { output: { clean: true } };
    await run(project);
    expect(await run(project)).toBe(true);

    write('gen/model/removedPet.ts', 'export type RemovedPet = string;\n');
    expect(await run(project)).toBe(false);
    expect(fs.existsSync(file('gen/model/removedPet.ts'))).toBe(false);
    expect(await run(project)).toBe(true);
  });

  it('skips with hand-written files that clean keeps', async () => {
    const project: Project = {
      output: {
        clean: ['!**/custom.ts'],
        mock: {
          generators: [{ type: 'msw' }],
          path: './mocks',
        },
      },
    };
    write('gen/custom.ts', '');
    write('mocks/handlers.ts', '');
    await run(project);
    expect(await run(project)).toBe(true);

    write('mocks/old.msw.ts', '');
    expect(await run(project)).toBe(false);
    expect(fs.existsSync(file('mocks/handlers.ts'))).toBe(true);
  });

  it('generates again after a change to a file:// reference', async () => {
    write(
      'spec.yaml',
      SPEC.replace('./pet.yaml', pathToFileURL(file('pet.yaml')).href),
    );
    await run();
    expect(await run()).toBe(true);

    write('pet.yaml', PET.replace('name', 'nick'));
    expect(await run()).toBe(false);
  });

  it('restores a barrel that the last run left as it was', async () => {
    write(
      'spec.yaml',
      SPEC.replace(
        '      responses:',
        '      parameters: [{ name: limit, in: query, schema: { type: integer } }]\n      responses:',
      ).replace("$ref: './pet.yaml'", 'type: string'),
    );
    const project = { output: { operationSchemas: './gen/operations' } };
    await run(project);
    fs.appendFileSync(file('spec.yaml'), '# edited\n');
    await run(project);
    expect(await run(project)).toBe(true);

    fs.rmSync(file('gen/model/index.ts'));
    expect(await run(project)).toBe(false);
    expect(fs.existsSync(file('gen/model/index.ts'))).toBe(true);
  });

  it('restores a faker barrel that the last run left as it was', async () => {
    write(
      'spec.yaml',
      `openapi: 3.1.0
info: { title: Pets, version: 1.0.0 }
paths: {}
components: { schemas: { Pet: { type: object, properties: { name: { type: string } } } } }
`,
    );
    const project: Project = {
      output: {
        mock: {
          indexMockFiles: true,
          generators: [
            {
              type: 'faker',
              schemas: true,
              path: './mocks',
              schemasPath: './mocks/schemas',
            },
          ],
        },
      },
    };
    await run(project);
    const barrel = file('mocks/index.faker.ts');
    expect(fs.existsSync(barrel)).toBe(true);
    fs.appendFileSync(file('spec.yaml'), '# edited\n');
    await run(project);
    expect(await run(project)).toBe(true);

    fs.rmSync(barrel);
    expect(await run(project)).toBe(false);
    expect(fs.existsSync(barrel)).toBe(true);
  });

  it('generates again when the faker index that fixtures need appears', async () => {
    write(
      'spec.yaml',
      'openapi: 3.1.0\ninfo: { title: Pets, version: 1.0.0 }\npaths: {}\n',
    );
    const project: Project = {
      output: {
        mode: 'split',
        mock: {
          fixtures: true,
          indexMockFiles: true,
          generators: [{ type: 'faker' }],
        },
      },
    };
    await run(project);
    expect(await run(project)).toBe(true);

    write('gen/index.faker.ts', '');
    expect(await run(project)).toBe(false);
  });

  it('checks for name clashes again after another project changes a schema', async () => {
    write('gen/model/other.ts', 'export type ListPets200 = string;\n');
    write('gen/model/index.ts', "export * from './other';\n");
    await run();
    await run();
    expect(await run()).toBe(true);

    write('gen/model/other.ts', 'export type Other = string;\n');
    expect(await run()).toBe(false);
  });

  it('checks for name clashes again after a missing module of the barrel appears', async () => {
    write('gen/model/index.ts', "export * from './other';\n");
    await run();
    await run();
    expect(await run()).toBe(true);

    write('gen/model/other.ts', 'export type ListPets200 = string;\n');
    expect(await run()).toBe(false);
  });

  it('leaves out a schema factory that another project starts to export', async () => {
    write(
      'spec.yaml',
      `openapi: 3.1.0
info: { title: Pets, version: 1.0.0 }
paths: {}
components:
  schemas:
    Pet: { type: object, properties: { name: { type: string } } }
`,
    );
    write('mocks/other.faker.ts', 'export const getOtherMock = () => 1;\n');
    write('mocks/index.faker.ts', "export * from './other.faker';\n");
    const project: Project = {
      output: {
        mock: {
          indexMockFiles: true,
          generators: [
            {
              type: 'faker',
              schemas: true,
              path: './mocks',
              schemasPath: './mocks/schemas',
            },
          ],
        },
      },
    };
    const readBarrel = () =>
      fs.readFileSync(file('mocks/index.faker.ts'), 'utf8');
    await run(project);
    expect(readBarrel()).toContain('getPetMock');
    expect(await run(project)).toBe(true);

    write('mocks/other.faker.ts', 'export const getPetMock = () => 1;\n');
    expect(await run(project)).toBe(false);
    expect(readBarrel()).not.toContain('getPetMock');
  });

  it('generates again after a formatter upgrade', async () => {
    const manifest = file('node_modules/prettier/package.json');
    const install = (version: string) => {
      write(
        'node_modules/prettier/package.json',
        JSON.stringify({ name: 'prettier', version }),
      );
      // A new process would not have it cached.
      const { cache } = createRequire(import.meta.url);
      for (const key of Object.keys(cache)) {
        if (key.endsWith(path.relative(workspace, manifest))) delete cache[key];
      }
    };
    const project: Project = { output: { formatter: 'prettier' } };
    install('3.0.0');
    await run(project);
    expect(await run(project)).toBe(true);

    install('3.1.0');
    expect(await run(project)).toBe(false);
  });

  it('generates again after a formatter config change in the working directory', async () => {
    write('app/.keep', '');
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(file('app'));
    try {
      const project: Project = { output: { formatter: 'prettier' } };
      await run(project);
      expect(await run(project)).toBe(true);

      write('app/biome.json', '{}');
      expect(await run(project)).toBe(false);
    } finally {
      cwd.mockRestore();
    }
  });

  it('always generates when prettier fails', async () => {
    write('.prettierrc', '{"plugins":["./missing.mjs"]}');
    const project: Project = { output: { formatter: 'prettier' } };
    await run(project);
    expect(await run(project)).toBe(false);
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
    [
      'a mutator that only esbuild can find',
      {
        output: {
          override: {
            mutator: {
              path: 'my-request',
              name: 'request',
              alias: { 'my-request': './mutator.ts' },
            },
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

  it('repeats a warning that another project gave too', async () => {
    const project = (name: string): Project => ({
      name,
      output: {
        target: `./${name}/pets.ts`,
        schemas: `./${name}/model`,
        client: 'react-query',
      },
    });
    await run(project('a'));
    await run(project('b'));

    const warnings: string[] = [];
    const reporter = {
      ...noopReporter,
      warn: ({ message }: { message: string }) => void warnings.push(message),
    };
    expect(await run(project('b'), reporter)).toBe(true);
    expect(warnings.join()).toContain('Could not determine the installed');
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
