import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  collectReferencedFiles,
  getMappedInputs,
  getMapperExtensions,
} from './referenced-files';

describe('referenced files', () => {
  let workspace: string;

  const write = async (file: string, content: string) => {
    const fullPath = path.join(workspace, file);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content);
    return fullPath;
  };

  beforeEach(async () => {
    workspace = await realpath(
      await mkdtemp(path.join(os.tmpdir(), 'orval-referenced-files-')),
    );
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  describe('collectReferencedFiles', () => {
    it('follows references of referenced files', async () => {
      const spec = await write(
        'pets.openapi.yaml',
        "tag:\n  $ref: './schemas/tag.yaml#/Tag'\n",
      );
      const tag = await write(
        'schemas/tag.yaml',
        'Tag:\n  $ref: ../common/name.json\n',
      );
      const name = await write('common/name.json', '{ "type": "string" }');

      const files = await collectReferencedFiles([
        {
          file: spec,
          allowedRefs: ['./schemas/tag.yaml', './common/name.json'],
        },
      ]);

      expect(files).toEqual({
        contents: new Map([
          [tag, 'Tag:\n  $ref: ../common/name.json\n'],
          [name, '{ "type": "string" }'],
        ]),
        missing: new Set(),
        bySpec: new Map([[spec, [name, tag]]]),
        directRefs: new Map([[spec, './schemas/tag.yaml']]),
      });
    });

    it('reads JSON and flow mappings, and stops at cycles', async () => {
      const spec = await write(
        'pets.openapi.json',
        '{ "a": { "$ref": "./a.yaml" }, "b": { "$ref": "#/local" } }',
      );
      const a = await write('a.yaml', "a: { $ref: './b.yaml' }\n");
      const b = await write('b.yaml', 'b:\n  $ref: "./a.yaml"\n');

      const { contents } = await collectReferencedFiles([
        { file: spec, allowedRefs: ['*'] },
      ]);

      expect([...contents.keys()].toSorted()).toEqual([a, b]);
    });

    it('watches a spec that another file references', async () => {
      const spec = await write('pets.openapi.yaml', '$ref: ./shared.yaml\n');
      const shared = await write('shared.yaml', '$ref: ./pets.openapi.yaml\n');

      const { contents } = await collectReferencedFiles([
        { file: spec, allowedRefs: ['./shared.yaml'] },
      ]);

      expect([...contents.keys()].toSorted()).toEqual(
        [spec, shared].toSorted(),
      );
    });

    it('reads quoted values up to their closing quote', async () => {
      const spec = await write(
        'pets.openapi.json',
        '{ "a": { "$ref": "./my schemas.yaml#/Name" } }',
      );
      const name = await write('my schemas.yaml', "$ref: './my tag.yaml'\n");
      const tag = await write('my tag.yaml', 'type: string\n');

      const { contents } = await collectReferencedFiles([
        { file: spec, allowedRefs: ['./my schemas.yaml', './my tag.yaml'] },
      ]);

      expect([...contents.keys()]).toEqual([name, tag]);
    });

    it('does not read a target that `externalRefs.allow` refuses', async () => {
      const spec = await write(
        'pets.openapi.yaml',
        'a:\n  $ref: ./allowed.yaml\nb:\n  $ref: ./refused.yaml\n',
      );
      const allowed = await write('allowed.yaml', '$ref: ./nested.yaml\n');
      await write('refused.yaml', 'type: string\n');
      await write('nested.yaml', 'type: string\n');

      const { contents, missing } = await collectReferencedFiles([
        { file: spec, allowedRefs: ['./allowed.yaml'] },
      ]);

      expect([...contents.keys()]).toEqual([allowed]);
      expect(missing).toEqual(new Set());
    });

    it('refuses every target by default', async () => {
      const spec = await write('pets.openapi.yaml', '$ref: /dev/zero\n');

      expect(
        await collectReferencedFiles([{ file: spec, allowedRefs: [] }]),
      ).toEqual({
        contents: new Map(),
        missing: new Set(),
        bySpec: new Map([[spec, []]]),
        directRefs: new Map([[spec, '/dev/zero']]),
      });
    });

    it('does not read what is not a regular file', async () => {
      // A folder stands for a FIFO or a device such as `/dev/zero`, on every
      // platform.
      await mkdir(path.join(workspace, 'folder'));
      const spec = await write('pets.openapi.yaml', '$ref: ./folder\n');

      expect(
        await collectReferencedFiles([{ file: spec, allowedRefs: ['*'] }]),
      ).toEqual({
        contents: new Map(),
        missing: new Set(),
        bySpec: new Map([[spec, [path.join(workspace, 'folder')]]]),
        directRefs: new Map([[spec, './folder']]),
      });
    });

    it('lists missing targets apart, and skips URLs', async () => {
      const spec = await write(
        'pets.openapi.yaml',
        '$ref: https://example.com/pet.yaml\nother:\n  $ref: ./missing.yaml\n',
      );

      expect(
        await collectReferencedFiles([{ file: spec, allowedRefs: ['*'] }]),
      ).toEqual({
        contents: new Map(),
        missing: new Set([path.join(workspace, 'missing.yaml')]),
        bySpec: new Map([[spec, [path.join(workspace, 'missing.yaml')]]]),
        directRefs: new Map([
          [spec, './missing.yaml\nhttps://example.com/pet.yaml'],
        ]),
      });
    });

    it('keeps the files of every project that reads a spec', async () => {
      const spec = await write(
        'pets.openapi.yaml',
        "a:\n  $ref: './a.yaml'\nb:\n  $ref: './b.yaml'\n",
      );
      const a = await write('a.yaml', 'type: string\n');
      const b = await write('b.yaml', 'type: string\n');

      const { bySpec } = await collectReferencedFiles([
        { file: spec, allowedRefs: ['./a.yaml'] },
        { file: spec, allowedRefs: ['./b.yaml'] },
      ]);

      expect(bySpec).toEqual(new Map([[spec, [a, b]]]));
    });
  });

  describe('getMapperExtensions', () => {
    it('reads the extensions of the orval entries', async () => {
      const tsconfig = await write(
        'tsconfig.json',
        JSON.stringify({
          contentMappers: [
            { package: 'orval', extensions: ['.api.yaml'] },
            { package: 'other', extensions: ['.other'] },
          ],
        }),
      );

      expect(getMapperExtensions(tsconfig)).toEqual(['.api.yaml']);
    });

    it('defaults to the extensions of the package.json', async () => {
      const tsconfig = await write(
        'tsconfig.json',
        JSON.stringify({ contentMappers: [{ package: 'orval' }] }),
      );

      expect(getMapperExtensions(tsconfig)).toEqual([
        '.openapi.yaml',
        '.openapi.yml',
      ]);
    });
  });

  describe('getMappedInputs', () => {
    it('lists the served specs and the fallbacks before them', async () => {
      const inputs = await getMappedInputs(
        {
          pets: { input: './pets.openapi.yaml', output: './pets.ts' },
          users: async () => ({
            input: {
              target: ['./users.json', './users.openapi.yml'],
              parserOptions: { externalRefs: { allow: ['./user.yaml'] } },
            },
            output: './users.ts',
          }),
          remote: {
            input: 'https://example.com/remote.openapi.yaml',
            output: './remote.ts',
          },
        },
        workspace,
        ['.openapi.yaml', '.openapi.yml'],
      );

      expect(inputs).toEqual({
        specs: [
          {
            file: path.join(workspace, 'pets.openapi.yaml'),
            allowedRefs: [],
            fallbacks: [],
          },
          {
            file: path.join(workspace, 'users.openapi.yml'),
            allowedRefs: ['./user.yaml'],
            fallbacks: [path.join(workspace, 'users.json')],
          },
        ],
        fallbacks: [path.join(workspace, 'users.json')],
      });
    });
  });
});
