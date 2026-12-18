import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  collectReferencedFiles,
  getMappedSpecFiles,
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

      const files = await collectReferencedFiles([spec]);

      expect(files).toEqual(
        new Map([
          [tag, 'Tag:\n  $ref: ../common/name.json\n'],
          [name, '{ "type": "string" }'],
        ]),
      );
    });

    it('reads JSON and flow mappings, and stops at cycles', async () => {
      const spec = await write(
        'pets.openapi.json',
        '{ "a": { "$ref": "./a.yaml" }, "b": { "$ref": "#/local" } }',
      );
      const a = await write('a.yaml', "a: { $ref: './b.yaml' }\n");
      const b = await write('b.yaml', 'b:\n  $ref: "./a.yaml"\n');

      const files = await collectReferencedFiles([spec]);

      expect([...files.keys()].toSorted()).toEqual([a, b]);
    });

    it('watches a spec that another file references', async () => {
      const spec = await write('pets.openapi.yaml', '$ref: ./shared.yaml\n');
      const shared = await write('shared.yaml', '$ref: ./pets.openapi.yaml\n');

      const files = await collectReferencedFiles([spec]);

      expect([...files.keys()].toSorted()).toEqual([spec, shared].toSorted());
    });

    it('skips URLs and missing files', async () => {
      const spec = await write(
        'pets.openapi.yaml',
        '$ref: https://example.com/pet.yaml\nother:\n  $ref: ./missing.yaml\n',
      );

      expect(await collectReferencedFiles([spec])).toEqual(new Map());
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

  describe('getMappedSpecFiles', () => {
    it('lists the local inputs with a mapped extension', async () => {
      const files = await getMappedSpecFiles(
        {
          pets: { input: './pets.openapi.yaml', output: './pets.ts' },
          users: async () => ({
            input: { target: ['./users.openapi.yml', './users.json'] },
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

      expect(files).toEqual([
        path.join(workspace, 'pets.openapi.yaml'),
        path.join(workspace, 'users.openapi.yml'),
      ]);
    });
  });
});
