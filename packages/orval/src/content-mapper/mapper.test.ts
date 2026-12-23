import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vite-plus/test';

import { createContentMapper } from './mapper';

const SPEC = `openapi: 3.1.0
info: { title: Pets, version: 1.0.0 }
paths: {}
components:
  schemas:
    Pet:
      type: object
      required: [name]
      properties:
        name: { type: string }
        tag: { $ref: './tag.yaml' }
`;

describe('createContentMapper', () => {
  let workspace: string;
  let tsconfig: string;
  let specFile: string;
  let mapper: ReturnType<typeof createContentMapper>;

  const writeConfig = (
    projects: Record<string, unknown>,
    file = 'orval.config.mjs',
  ) =>
    writeFile(
      path.join(workspace, file),
      `export default ${JSON.stringify(projects)};\n`,
    );

  const petsProject = (overrides: Record<string, unknown> = {}) => ({
    input: {
      target: './pets.openapi.yaml',
      parserOptions: { externalRefs: { allow: ['./tag.yaml'] } },
    },
    output: './pets.ts',
    ...overrides,
  });

  const open = (options?: unknown, handle = 'p1') =>
    mapper.openProject({
      configFileName: tsconfig,
      projectHandle: handle,
      options,
      compilerOptions: {},
    });

  const transform = (content = SPEC, handle = 'p1') =>
    mapper.transform({ fileName: specFile, content, projectHandle: handle });

  beforeEach(async () => {
    workspace = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'orval-content-mapper-')),
    );
    tsconfig = path.join(workspace, 'tsconfig.json');
    specFile = path.join(workspace, 'pets.openapi.yaml');
    await writeFile(tsconfig, '{}\n');
    await writeFile(specFile, SPEC);
    await writeFile(
      path.join(workspace, 'tag.yaml'),
      'type: string\nenum: [cat, dog]\n',
    );
    mapper = createContentMapper();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(workspace, { recursive: true, force: true });
  });

  describe('initialize', () => {
    it('uses utf-16 positions and the orval diagnostic source', () => {
      expect(
        mapper.initialize({ positionEncodings: ['utf-8', 'utf-16'] }),
      ).toEqual({ positionEncoding: 'utf-16', diagnosticSource: 'orval' });
    });

    it('rejects a host without utf-16 positions', () => {
      expect(() => mapper.initialize({ positionEncodings: ['utf-8'] })).toThrow(
        'utf-16',
      );
    });
  });

  describe('openProject', () => {
    it('watches the config found next to the tsconfig', async () => {
      await writeConfig({ pets: petsProject() });

      const result = await open();

      expect(result.watchedFiles).toEqual([
        path.join(workspace, 'orval.config.mjs'),
        path.join(workspace, 'tag.yaml'),
      ]);
      expect(result.configIdentity).not.toBe('');
      expect(result.optionDiagnostics).toBeUndefined();
    });

    it('changes the config identity when the config changes', async () => {
      await writeConfig({ pets: petsProject() });
      const before = await open();

      await writeConfig({ pets: petsProject({ output: './other.ts' }) });
      const after = await open(undefined, 'p2');

      expect(after.configIdentity).not.toBe(before.configIdentity);
    });

    it('changes the config identity when a referenced file changes', async () => {
      await writeConfig({ pets: petsProject() });
      const before = await open();

      await writeFile(
        path.join(workspace, 'tag.yaml'),
        'type: string\nenum: [cat, dog, bird]\n',
      );
      const after = await open(undefined, 'p2');

      expect(after.configIdentity).not.toBe(before.configIdentity);
    });

    it('watches a referenced file that does not exist yet', async () => {
      await writeConfig({ pets: petsProject() });
      await rm(path.join(workspace, 'tag.yaml'));

      const result = await open();

      expect(result.watchedFiles).toEqual([
        path.join(workspace, 'orval.config.mjs'),
        path.join(workspace, 'tag.yaml'),
      ]);
    });

    it('does not watch a reference that `externalRefs.allow` refuses', async () => {
      await writeConfig({
        pets: petsProject({ input: './pets.openapi.yaml' }),
      });

      expect((await open()).watchedFiles).toEqual([
        path.join(workspace, 'orval.config.mjs'),
      ]);
    });

    it('watches a fallback input listed before the spec', async () => {
      const primary = path.join(workspace, 'primary.openapi.yaml');
      await writeConfig({
        pets: petsProject({
          input: {
            target: ['./primary.openapi.yaml', './pets.openapi.yaml'],
            parserOptions: { externalRefs: { allow: ['./tag.yaml'] } },
          },
        }),
      });
      const before = await open();
      expect(before.watchedFiles).toContain(primary);

      await writeFile(primary, SPEC);
      const after = await open(undefined, 'p2');

      expect(after.configIdentity).not.toBe(before.configIdentity);
    });

    it('does not watch the references of a spec it does not map', async () => {
      await writeConfig({
        pets: petsProject({
          input: {
            target: './pets.yaml',
            parserOptions: { externalRefs: { allow: ['./tag.yaml'] } },
          },
        }),
      });
      await writeFile(path.join(workspace, 'pets.yaml'), SPEC);

      expect((await open()).watchedFiles).toEqual([
        path.join(workspace, 'orval.config.mjs'),
      ]);
    });

    it('resolves the `config` option from the tsconfig folder', async () => {
      await writeConfig({ pets: petsProject() }, 'api.config.mjs');

      const result = await open({ config: './api.config.mjs' });

      expect(result.watchedFiles).toEqual([
        path.join(workspace, 'api.config.mjs'),
        path.join(workspace, 'tag.yaml'),
      ]);
      expect((await transform()).diagnostics).toBeUndefined();
    });

    it('reports invalid options', async () => {
      await writeConfig({ pets: petsProject() });

      const result = await open({ config: 1, unknown: true });

      expect(result.optionDiagnostics).toEqual([
        expect.objectContaining({ path: ['config'] }),
        expect.objectContaining({ path: ['unknown'] }),
      ]);
      // tsc does not print option diagnostics, so the spec reports them too.
      expect((await transform()).diagnostics).toEqual([
        {
          messageText: `The options of the orval content mapper in ${tsconfig} are invalid.`,
          start: 0,
          length: 0,
          code: 1002,
        },
      ]);
    });

    it('watches where a missing config would be', async () => {
      const result = await open();

      expect(result.watchedFiles).toContain(
        path.join(workspace, 'orval.config.ts'),
      );
      expect((await transform()).diagnostics).toEqual([
        expect.objectContaining({
          messageText: `No config file found in ${workspace}`,
          start: 0,
        }),
      ]);
    });
  });

  describe('transform', () => {
    // The header reads a file that the outputs do not depend on, so a stale
    // header shows that the output came from the cache.
    const writeConfigWithHeader = () =>
      writeFile(
        path.join(workspace, 'orval.config.mjs'),
        `import { readFileSync } from 'node:fs';
const header = () => [readFileSync(new URL('./header.txt', import.meta.url), 'utf8')];
const project = (target, allow) => ({
  input: { target, parserOptions: { externalRefs: { allow } } },
  output: { target: './out.ts', override: { header } },
});
export default {
  pets: project('./pets.openapi.yaml', ['./tag.yaml']),
  users: project('./users.openapi.yaml', []),
};
`,
      );

    it('reuses the output of a spec whose dependencies did not change', async () => {
      const usersFile = path.join(workspace, 'users.openapi.yaml');
      const users = SPEC.replace("        tag: { $ref: './tag.yaml' }\n", '');
      await writeFile(usersFile, users);
      await writeFile(path.join(workspace, 'header.txt'), 'first');
      await writeConfigWithHeader();
      await open();
      const transformUsers = (handle: string) =>
        mapper.transform({
          fileName: usersFile,
          content: users,
          projectHandle: handle,
        });
      expect((await transformUsers('p1')).text).toContain('first');

      // Only the pets spec references tag.yaml.
      await writeFile(path.join(workspace, 'header.txt'), 'second');
      await writeFile(
        path.join(workspace, 'tag.yaml'),
        'type: string\nenum: [cat, dog, bird]\n',
      );
      await open(undefined, 'p2');

      expect((await transformUsers('p2')).text).toContain('first');
      expect((await transform(SPEC, 'p2')).text).toContain('second');
    });

    it('generates again when the content references other files', async () => {
      await writeFile(path.join(workspace, 'header.txt'), 'first');
      await writeConfigWithHeader();
      // The spec on disk does not reference tag.yaml, but the unsaved content
      // does.
      await writeFile(
        specFile,
        SPEC.replace("        tag: { $ref: './tag.yaml' }\n", ''),
      );
      await open();
      expect((await transform()).text).toContain('first');

      await writeFile(path.join(workspace, 'header.txt'), 'second');
      await writeFile(
        path.join(workspace, 'tag.yaml'),
        'type: string\nenum: [cat, dog, bird]\n',
      );
      await open(undefined, 'p2');

      const result = await transform(SPEC, 'p2');
      expect(result.text).toContain('second');
      expect(result.text).toContain("'bird'");
    });

    it('generates again when the content changes', async () => {
      await writeFile(path.join(workspace, 'header.txt'), 'first');
      await writeConfigWithHeader();
      await writeFile(path.join(workspace, 'users.openapi.yaml'), SPEC);
      await open();
      expect((await transform()).text).toContain('first');

      await writeFile(path.join(workspace, 'header.txt'), 'second');

      expect((await transform()).text).toContain('first');
      expect((await transform(`${SPEC}\n`)).text).toContain('second');
    });

    it('returns the types of the spec', async () => {
      await writeConfig({ pets: petsProject() });
      await open();

      const result = await transform();

      expect(result.diagnostics).toBeUndefined();
      expect(result.extension).toBe('.ts');
      expect(result.text).toContain('export interface Pet {');
      expect(result.text).toContain("export type PetTag = 'cat' | 'dog';");
    });

    it('returns the client with the types under contentMapper.client', async () => {
      await writeConfig({
        pets: petsProject({
          output: {
            client: 'fetch',
            contentMapper: { schemas: true, client: true },
          },
        }),
      });
      await open();

      const result = await transform(
        SPEC.replace(
          'paths: {}',
          'paths:\n  /pets:\n    get:\n      operationId: listPets\n      responses:\n        "204": { description: No content }',
        ),
      );

      expect(result.diagnostics).toBeUndefined();
      expect(result.text).toContain('export interface Pet {');
      expect(result.text).toContain('export const listPets = async (');
    });

    describe('mappings', () => {
      const mapped = async (content: string, overrides = {}) => {
        await writeConfig({ pets: petsProject(overrides) });
        await open();
        const { text, mappings, diagnostics } = await transform(content);
        // A failed transform has no mappings either.
        expect(diagnostics).toBeUndefined();
        if (!mappings) throw new Error('No mappings');
        return {
          mappings,
          pairs: mappings.map(([vStart, vLength, oStart, oLength]) => [
            text.slice(vStart, vStart + vLength),
            content.slice(oStart, oStart + oLength),
          ]),
        };
      };

      const OWNER = `\n    Owner:\n      type: object\n      properties:\n        pet: { $ref: '#/components/schemas/Pet' }`;

      it('maps each type to its schema key, for every feature but Rename', async () => {
        const { mappings, pairs } = await mapped(SPEC);

        // PetTag comes from a property, not a key.
        expect(pairs).toEqual([['Pet', 'Pet']]);
        expect(mappings[0].slice(4)).toEqual([2, 1 | 8 | 16 | 64 | 128]);
      });

      it('maps a type whose name differs from its key', async () => {
        const { pairs } = await mapped(SPEC, {
          output: {
            target: './pets.ts',
            override: { components: { schemas: { suffix: 'Dto' } } },
          },
        });

        expect(pairs).toEqual([['PetDto', 'Pet']]);
      });

      it('orders the mappings by the types, not by the keys', async () => {
        // Owner comes first in the spec, but after Pet, which it uses, in the
        // output.
        const content = SPEC.replace('  schemas:', `  schemas:${OWNER}`);
        const { mappings, pairs } = await mapped(content);

        expect(pairs).toEqual([
          ['Pet', 'Pet'],
          ['Owner', 'Owner'],
        ]);
        expect(mappings[0][0]).toBeLessThan(mappings[1][0]);
        expect(mappings[0][2]).toBeGreaterThan(mappings[1][2]);
      });

      it('reads quoted keys past comments and blank lines', async () => {
        const content = SPEC.replace('    Pet:', "    # pets\n\n    'Pet':")
          .replaceAll('\n', '\r\n')
          .concat(
            OWNER.replace('    Owner:', '    "Owner":').slice(1),
            '\n  responses: {}\n',
          );
        const { pairs } = await mapped(content);

        expect(pairs).toEqual([
          ['Pet', 'Pet'],
          ['Owner', 'Owner'],
        ]);
      });

      it('maps no schema written in a flow mapping', async () => {
        const { mappings } = await mapped(
          SPEC.replace(
            /components:[\s\S]*/,
            'components: { schemas: { Pet: { type: object } } }\n',
          ),
        );

        expect(mappings).toEqual([]);
      });

      it('returns the mappings from the cache too', async () => {
        await writeConfig({ pets: petsProject() });
        await open();

        const first = await transform();
        const second = await transform();

        expect(second).toBe(first);
        expect(second.mappings).toHaveLength(1);
      });
    });

    it('reads the content it is given rather than the file', async () => {
      await writeConfig({ pets: petsProject() });
      await open();

      const result = await transform(
        SPEC.replace('name: { type: string }', 'nickname: { type: string }'),
      );

      expect(result.text).toContain('nickname?: string;');
    });

    it('serves a project without `contentMapper.schemas`', async () => {
      await writeConfig({
        pets: petsProject({ output: { target: './pets.ts', client: 'fetch' } }),
      });
      await open();

      expect((await transform()).text).toContain('export interface Pet {');
    });

    it('picks the project named by the `project` option', async () => {
      await writeConfig({
        a: petsProject({ output: './a.ts' }),
        b: petsProject({
          output: { target: './b.ts', override: { header: false } },
        }),
      });

      await open();
      expect((await transform()).diagnostics?.[0]?.messageText).toContain(
        'Several projects',
      );

      await open({ project: 'b' }, 'p2');
      const result = await transform(SPEC, 'p2');
      expect(result.diagnostics).toBeUndefined();
      expect(result.text).toContain('export interface Pet {');
      expect(result.text).not.toContain('Generated by orval');
    });

    it('selects again when a fallback input listed before appears', async () => {
      await writeConfig({
        pets: petsProject({
          input: {
            target: ['./primary.openapi.yaml', './pets.openapi.yaml'],
            parserOptions: { externalRefs: { allow: ['./tag.yaml'] } },
          },
        }),
      });
      await open();
      expect((await transform()).diagnostics).toBeUndefined();

      await writeFile(path.join(workspace, 'primary.openapi.yaml'), SPEC);

      expect((await transform()).diagnostics?.[0]?.messageText).toBe(
        `No project in ${path.join(workspace, 'orval.config.mjs')} has ${specFile} as its input`,
      );
    });

    it('reports a spec that no project reads', async () => {
      await writeConfig({
        other: { input: './other.yaml', output: './other.ts' },
      });
      await open();

      expect((await transform()).diagnostics).toEqual([
        {
          messageText: `No project in ${path.join(workspace, 'orval.config.mjs')} has ${specFile} as its input`,
          start: 0,
          length: 0,
          code: 1003,
        },
      ]);
    });

    it('reports a YAML syntax error where it is', async () => {
      await writeConfig({ pets: petsProject() });
      await open();
      const content = 'openapi: 3.1.0\ninfo: [\n  a: b: c\n';

      const result = await transform(content);

      expect(result.text).toBe('');
      expect(result.diagnostics).toEqual([
        {
          messageText: 'missed comma between flow collection entries',
          start: content.indexOf('a: b: c') + 4,
          length: 1,
          code: 1003,
        },
      ]);
    });

    it('logs to stderr, not stdout', async () => {
      await writeConfig({
        pets: petsProject({
          input: {
            target: './pets.openapi.yaml',
            parserOptions: { externalRefs: { allow: ['*'] } },
          },
        }),
      });
      await open();
      const log = vi.spyOn(console, 'log');
      const error = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      await transform();

      expect(log).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('External $ref documents being resolved'),
      );
    });

    it('rejects an unknown project handle', async () => {
      await expect(transform(SPEC, 'missing')).rejects.toThrow(
        'Unknown project handle',
      );
    });
  });
});
