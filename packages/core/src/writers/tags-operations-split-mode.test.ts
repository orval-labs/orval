import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  createSplitModeOperation,
  createSplitModeOutput,
  createSplitModeProps,
} from '../test-utils/split-modes';
import { OutputClient, OutputMode } from '../types';
import { writeTagsOperationsSplitMode } from './tags-operations-split-mode';

describe('writeTagsOperationsSplitMode', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'orval-tags-operations-split-mode-'),
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('writes a runtime file and a schemas file per operation', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        schemas: [
          { name: 'Pet', model: '', imports: [], schema: {} },
          { name: 'Unused', model: '', imports: [], schema: {} },
        ],
        operations: {
          getPet: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'getPet',
            imports: [{ name: 'Pet' }],
            implementation:
              'export const useGetPet = (): Pet => ({}) as Pet;\n',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS_SPLIT,
        client: OutputClient.REACT_QUERY,
      }),
    };

    const paths = await writeTagsOperationsSplitMode({
      ...props,
      needSchema: false,
    });

    const implementationPath = path.join(tmpDir, 'pets', 'get-pet.ts');
    const schemasPath = path.join(tmpDir, 'pets', 'get-pet.schemas.ts');

    expect(fs.existsSync(implementationPath)).toBe(true);
    expect(fs.existsSync(schemasPath)).toBe(true);
    expect(paths).toEqual(
      expect.arrayContaining([implementationPath, schemasPath]),
    );

    // Only the referenced schema (`Pet`) lands in the operation's schemas
    // file; unrelated component schemas are not pulled in.
    const schemasContent = fs.readFileSync(schemasPath, 'utf8');
    expect(schemasContent).not.toContain('Unused');
  });

  it('indexes schemas once across tags and keeps transitive declarations in order', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);
    let unrelatedReads = 0;

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        schemas: [
          { name: 'Pet', model: 'export const Pet = {};', imports: [] },
          {
            name: 'Dog',
            model: 'export type Dog = {};',
            imports: [],
            schema: {},
          },
          {
            name: 'Pet',
            model: 'export type Pet = Dog | Cat;',
            imports: [{ name: 'Dog' }, { name: 'Cat' }],
            schema: {},
          },
          {
            name: 'Cat',
            model: 'export type Cat = {};',
            imports: [],
            schema: {},
          },
          {
            get name() {
              unrelatedReads++;
              return 'Unrelated';
            },
            model: 'export type Unrelated = {};',
            imports: [],
            schema: {},
          },
        ],
        operations: {
          getPet: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'getPet',
            imports: [{ name: 'Pet' }],
            implementation:
              'export const useGetPet = (): Pet => ({}) as Pet;\n',
          }),
          getDog: createSplitModeOperation({
            tags: ['dogs'],
            operationName: 'getDog',
            imports: [{ name: 'Dog' }],
            implementation: 'export const getDog = (): Dog => ({});',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS_SPLIT,
        client: OutputClient.REACT_QUERY,
      }),
    };

    await writeTagsOperationsSplitMode({ ...props, needSchema: false });

    const schemasContent = fs.readFileSync(
      path.join(tmpDir, 'pets', 'get-pet.schemas.ts'),
      'utf8',
    );
    expect(schemasContent.trim().split('\n')).toEqual([
      'export const Pet = {};',
      'export type Dog = {};',
      'export type Pet = Dog | Cat;',
      'export type Cat = {};',
    ]);
    const dogPath = path.join(tmpDir, 'dogs', 'get-dog.schemas.ts');
    expect(fs.readFileSync(dogPath, 'utf8').trim()).toBe(
      'export type Dog = {};',
    );
    expect(unrelatedReads).toBe(1);
  });

  it('follows schema imports that already carry an importPath into the schemas directory', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    // With `output.schemas` set, the schemas writer runs first and rewrites
    // each component-schema import with the path to its file in that
    // directory. The per-operation schemas file must still include those
    // schemas, otherwise `Pet` refers to `Dog` / `Cat` that are declared
    // nowhere in the file.
    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        schemas: [
          {
            name: 'Pet',
            model: 'export type Pet = Dog | Cat;',
            imports: [
              { name: 'Dog', importPath: './dog' },
              { name: 'Cat', importPath: './cat' },
            ],
            schema: {},
          },
          {
            name: 'Dog',
            model: 'export type Dog = {};',
            imports: [],
            schema: {},
          },
          {
            name: 'Cat',
            model: 'export type Cat = {};',
            imports: [],
            schema: {},
          },
        ],
        operations: {
          getPet: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'getPet',
            imports: [{ name: 'Pet' }],
            implementation:
              'export const useGetPet = (): Pet => ({}) as Pet;\n',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS_SPLIT,
        client: OutputClient.REACT_QUERY,
        schemas: path.join(tmpDir, 'model'),
      }),
    };

    await writeTagsOperationsSplitMode({ ...props, needSchema: false });

    const content = fs.readFileSync(
      path.join(tmpDir, 'pets', 'get-pet.schemas.ts'),
      'utf8',
    );
    expect(content).toContain('export type Pet = Dog | Cat;');
    expect(content).toContain('export type Dog = {};');
    expect(content).toContain('export type Cat = {};');
  });

  it('writes the shared global schemas file when needSchema is true and output.schemas is unset', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        schemas: [
          { name: 'Error', model: 'export type Error = {};', imports: [] },
        ],
        operations: {
          getPet: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'getPet',
            imports: [],
            implementation: 'export const useGetPet = () => {};\n',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS_SPLIT,
        client: OutputClient.REACT_QUERY,
      }),
    };

    const paths = await writeTagsOperationsSplitMode({
      ...props,
      needSchema: true,
    });

    const globalSchemasPath = path.join(tmpDir, 'petstore.schemas.ts');
    expect(fs.existsSync(globalSchemasPath)).toBe(true);
    expect(paths).toContain(globalSchemasPath);
    expect(fs.readFileSync(globalSchemasPath, 'utf8')).toContain(
      'export type Error',
    );
  });

  it('omits the schemas file when the operation references no component schema', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          getHealth: createSplitModeOperation({
            tags: ['health'],
            operationName: 'getHealth',
            imports: [],
            implementation: 'export const useGetHealth = () => true;\n',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS_SPLIT,
        client: OutputClient.REACT_QUERY,
      }),
    };

    const paths = await writeTagsOperationsSplitMode({
      ...props,
      needSchema: false,
    });

    expect(
      fs.existsSync(path.join(tmpDir, 'health', 'get-health.schemas.ts')),
    ).toBe(false);
    expect(paths.some((p) => p.endsWith('.schemas.ts'))).toBe(false);
  });

  it('writes a per-tag barrel that re-exports each operation runtime file, not its schemas file', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        schemas: [{ name: 'Pet', model: '', imports: [], schema: {} }],
        operations: {
          getPet: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'getPet',
            imports: [{ name: 'Pet' }],
            implementation:
              'export const useGetPet = (): Pet => ({}) as Pet;\n',
          }),
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
            imports: [],
            implementation: 'export const useListPets = () => [];\n',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS_SPLIT,
        client: OutputClient.REACT_QUERY,
        indexFiles: true,
      }),
    };

    await writeTagsOperationsSplitMode({ ...props, needSchema: false });

    const indexPath = path.join(tmpDir, 'pets', 'index.ts');
    expect(fs.existsSync(indexPath)).toBe(true);
    const content = fs.readFileSync(indexPath, 'utf8');
    expect(content).toMatch(/export \* from '\.\/get-pet';/);
    expect(content).toMatch(/export \* from '\.\/list-pets';/);
    // `.schemas` files are never barrel re-exported: two operations that
    // both reference the same component schema (e.g. a shared `Error` type)
    // would otherwise collide as an ambiguous re-export.
    expect(content).not.toMatch(/\.schemas/);
  });

  it('throws a clear error for a client that groups operations into a shared structure', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS_SPLIT,
        client: OutputClient.ANGULAR,
      }),
    };

    await expect(
      writeTagsOperationsSplitMode({ ...props, needSchema: false }),
    ).rejects.toThrow(/not supported with the 'angular' client/);
  });
  it('rejects the fetch factory, which cannot span per-operation files', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const output = createSplitModeOutput(target, {
      mode: OutputMode.TAGS_OPERATIONS_SPLIT,
      client: OutputClient.FETCH,
    });
    output.override.fetch.httpClientInjection = 'factory';

    await expect(
      writeTagsOperationsSplitMode({
        ...createSplitModeProps(target),
        output,
        needSchema: false,
      }),
    ).rejects.toThrow(/httpClientInjection: factory/);
  });

  it('rebases a relative importPath from the target directory onto the operation file', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const paths = await writeTagsOperationsSplitMode({
      ...baseProps,
      builder: {
        ...baseProps.builder,
        imports: async ({ imports }) =>
          imports
            .map(
              (dep) =>
                `import { ${dep.exports.map((e) => e.name).join(', ')} } from '${dep.dependency}';`,
            )
            .join('\n'),
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
            implementation: 'export const listPets = () => execute();\n',
            imports: [
              { name: 'execute', values: true, importPath: './runtime' },
            ],
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS_SPLIT,
        client: OutputClient.FETCH,
      }),
      needSchema: false,
    });

    const listPetsPath = path.join(tmpDir, 'pets', 'list-pets.ts');
    expect(paths).toContain(listPetsPath);
    expect(fs.readFileSync(listPetsPath, 'utf8')).toContain(
      "import { execute } from '../runtime';",
    );
  });
});
