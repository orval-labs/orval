import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';

import {
  createSplitModeOperation,
  createSplitModeOutput,
  createSplitModeProps,
} from '../test-utils/split-modes';
import { OutputClient, OutputMockType, OutputMode } from '../types';
import { writeTagsOperationsMode } from './tags-operations-mode';
import { generateTargetForTagsOperations } from './target-tags-operations';

describe('writeTagsOperationsMode', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'orval-tags-operations-mode-'),
    );
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('writes one file per operation nested under its tag directory', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
            implementation: 'export const useListPets = () => {};\n',
          }),
          getPet: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'getPet',
            implementation: 'export const useGetPet = () => {};\n',
          }),
          getHealth: createSplitModeOperation({
            tags: ['health'],
            operationName: 'getHealth',
            implementation: 'export const useGetHealth = () => {};\n',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
        indexFiles: true,
      }),
    };

    const paths = await writeTagsOperationsMode({
      ...props,
      needSchema: false,
    });

    const listPetsPath = path.join(tmpDir, 'pets', 'list-pets.ts');
    const getPetPath = path.join(tmpDir, 'pets', 'get-pet.ts');
    const getHealthPath = path.join(tmpDir, 'health', 'get-health.ts');

    expect(fs.existsSync(listPetsPath)).toBe(true);
    expect(fs.existsSync(getPetPath)).toBe(true);
    expect(fs.existsSync(getHealthPath)).toBe(true);
    expect(paths).toEqual(
      expect.arrayContaining([listPetsPath, getPetPath, getHealthPath]),
    );

    expect(fs.readFileSync(listPetsPath, 'utf8')).toContain('useListPets');
    expect(fs.readFileSync(getPetPath, 'utf8')).toContain('useGetPet');
    expect(fs.readFileSync(getHealthPath, 'utf8')).toContain('useGetHealth');
  });

  it('writes the operation when its tag contains a quoted path', async () => {
    const props = createSplitModeProps(path.join(tmpDir, 'petstore.ts'));
    props.output.mode = OutputMode.TAGS_OPERATIONS;
    props.output.client = OutputClient.FETCH;
    props.builder.operations.listPets.tags = ["Pets '/mine'"];

    const paths = await writeTagsOperationsMode({
      ...props,
      needSchema: false,
    });

    expect(paths).toContain(path.join(tmpDir, 'pets--mine', 'list-pets.ts'));
  });

  it('writes the shared global schemas file when needSchema is true and output.schemas is unset', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);
    const importsCalls: Array<{ imports: readonly { dependency: string }[] }> =
      [];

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
            imports: [{ name: 'Error' }],
            implementation:
              'export const useGetPet = (): Error => ({}) as Error;\n',
          }),
        },
        imports: async (args: {
          imports: readonly { dependency: string }[];
        }) => {
          importsCalls.push(args);
          return '';
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
        indexFiles: true,
      }),
    };

    const paths = await writeTagsOperationsMode({ ...props, needSchema: true });

    const globalSchemasPath = path.join(tmpDir, 'petstore.schemas.ts');
    expect(fs.existsSync(globalSchemasPath)).toBe(true);
    expect(paths).toContain(globalSchemasPath);
    expect(fs.readFileSync(globalSchemasPath, 'utf8')).toContain(
      'export type Error',
    );

    // Operation files live one directory deeper than the shared schemas
    // file (<dir>/<tag>/<op>.ts vs <dir>/petstore.schemas.ts), so the
    // resolved relative import must climb back up with `../`.
    expect(importsCalls[0]?.imports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dependency: '../petstore.schemas' }),
      ]),
    );
  });

  it('writes a per-tag barrel that re-exports every operation file', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
          }),
          getPet: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'getPet',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
        indexFiles: true,
      }),
    };

    const paths = await writeTagsOperationsMode({
      ...props,
      needSchema: false,
    });

    const indexPath = path.join(tmpDir, 'pets', 'index.ts');
    expect(fs.existsSync(indexPath)).toBe(true);
    expect(paths).toContain(indexPath);

    const content = fs.readFileSync(indexPath, 'utf8');
    expect(content).toMatch(/export \* from '\.\/list-pets'/);
    expect(content).toMatch(/export \* from '\.\/get-pet'/);
  });

  it('omits the per-tag barrel when indexFiles is false', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
        indexFiles: false,
      }),
    };

    await writeTagsOperationsMode({ ...props, needSchema: false });

    expect(fs.existsSync(path.join(tmpDir, 'pets', 'index.ts'))).toBe(false);
  });

  it('writes a shared per-tag helper file once when the header emits shared boilerplate', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        header: async () => ({
          implementation: 'type AwaitedInput<T> = PromiseLike<T> | T;\n',
          implementationMock: '',
        }),
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
          }),
          getPet: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'getPet',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
      }),
    };

    const paths = await writeTagsOperationsMode({
      ...props,
      needSchema: false,
    });

    const helperPath = path.join(tmpDir, 'pets', 'pets.helpers.ts');
    expect(fs.existsSync(helperPath)).toBe(true);
    expect(paths).toContain(helperPath);
    expect(fs.readFileSync(helperPath, 'utf8')).toContain('AwaitedInput');

    // Each operation file imports the shared helper rather than redeclaring it.
    const listPetsContent = fs.readFileSync(
      path.join(tmpDir, 'pets', 'list-pets.ts'),
      'utf8',
    );
    expect(listPetsContent).toContain(
      "import type { AwaitedInput } from './pets.helpers';",
    );
    expect(listPetsContent).not.toContain('type AwaitedInput<T>');
  });

  it('imports a runtime helper (e.g. withQueryKey) as a value, not a type-only import', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        header: async () => ({
          implementation:
            'const withQueryKey = (query, queryKey) => ({ ...query, queryKey });\n',
          implementationMock: '',
        }),
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
            implementation:
              'export const useListPets = () => withQueryKey({}, []);\n',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
      }),
    };

    await writeTagsOperationsMode({ ...props, needSchema: false });

    const listPetsContent = fs.readFileSync(
      path.join(tmpDir, 'pets', 'list-pets.ts'),
      'utf8',
    );
    expect(listPetsContent).toContain(
      "import { withQueryKey } from './pets.helpers';",
    );
    expect(listPetsContent).not.toContain('import type { withQueryKey }');
  });

  it('omits the helper file when the header emits no shared boilerplate', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
      }),
    };

    const paths = await writeTagsOperationsMode({
      ...props,
      needSchema: false,
    });

    expect(fs.existsSync(path.join(tmpDir, 'pets', 'pets.helpers.ts'))).toBe(
      false,
    );
    expect(paths.some((p) => p.endsWith('.helpers.ts'))).toBe(false);
  });

  it('writes a per-operation mock file when mocks are deinlined', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const mockDir = path.join(tmpDir, 'mocks');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
        mock: {
          indexMockFiles: false,
          inline: false,
          path: mockDir,
          generators: [{ type: OutputMockType.MSW }],
        },
      }),
    };

    const paths = await writeTagsOperationsMode({
      ...props,
      needSchema: false,
    });

    const mockPath = path.join(mockDir, 'pets', 'list-pets.msw.ts');
    expect(fs.existsSync(mockPath)).toBe(true);
    expect(paths).toContain(mockPath);
  });

  it('calls each handler factory inside the per-operation aggregate mock helper', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const mockDir = path.join(tmpDir, 'mocks');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        header: async () => ({
          implementation: '',
          implementationMock: 'export const getPetsMock = () => [\n',
        }),
        footer: async () => ({
          implementation: '',
          implementationMock: '\n]\n',
        }),
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
            mockOutputs: [
              {
                type: OutputMockType.MSW,
                implementation: {
                  function: '',
                  handler: 'export const getListPetsMockHandler = () => {};\n',
                  handlerName: 'getListPetsMockHandler',
                },
                imports: [],
              },
            ],
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
        mock: {
          indexMockFiles: false,
          inline: false,
          path: mockDir,
          generators: [{ type: OutputMockType.MSW }],
        },
      }),
    };

    await writeTagsOperationsMode({ ...props, needSchema: false });

    const content = fs.readFileSync(
      path.join(mockDir, 'pets', 'list-pets.msw.ts'),
      'utf8',
    );
    // The aggregate returns handler instances, not the factories themselves.
    expect(content).toContain(
      'export const getPetsMock = () => [\n  getListPetsMockHandler()\n]',
    );
    expect(content).not.toMatch(/getListPetsMockHandler\s*\n\]/);
  });

  it('writes a single mock index aggregating operations across every tag', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const mockDir = path.join(tmpDir, 'mocks');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            tags: ['pets'],
            operationName: 'listPets',
          }),
          getHealth: createSplitModeOperation({
            tags: ['health'],
            operationName: 'getHealth',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.REACT_QUERY,
        mock: {
          indexMockFiles: true,
          inline: false,
          path: mockDir,
          generators: [{ type: OutputMockType.MSW }],
        },
      }),
    };

    const paths = await writeTagsOperationsMode({
      ...props,
      needSchema: false,
    });

    // The mock index lives at a tag-independent root path, so it must list
    // operations from BOTH tags — before the write-once fix, only the
    // last-completing tag survived.
    const mockIndexPath = path.join(mockDir, 'index.msw.ts');
    expect(fs.existsSync(mockIndexPath)).toBe(true);
    expect(paths).toContain(mockIndexPath);

    // Assert the exact export line, not just the file path: the index must
    // re-export the mock's real handler name (`mockHandler`, per the
    // `createSplitModeOperation` fixture) under a tag+operation-derived
    // alias. Both fixture operations share the same `handlerName`
    // (`mockHandler`), so re-exporting it verbatim from both would produce
    // two identically-named exports in this one barrel file.
    const mockIndex = fs.readFileSync(mockIndexPath, 'utf8');
    expect(mockIndex).toContain(
      "export { mockHandler as PetsListPetsMockHandler } from './pets/list-pets.msw'",
    );
    expect(mockIndex).toContain(
      "export { mockHandler as HealthGetHealthMockHandler } from './health/get-health.msw'",
    );
  });

  it('throws a clear error for a client that groups operations into a shared structure', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.ANGULAR,
      }),
    };

    await expect(
      writeTagsOperationsMode({ ...props, needSchema: false }),
    ).rejects.toThrow(/not supported with the 'angular' client/);
  });

  it('throws a clear error for axios, which wraps operations in a per-tag factory', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const props = {
      ...baseProps,
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_OPERATIONS,
        client: OutputClient.AXIOS,
      }),
    };

    await expect(
      writeTagsOperationsMode({ ...props, needSchema: false }),
    ).rejects.toThrow(/not supported with the 'axios' client/);
  });
  it('rejects the fetch factory, which cannot span per-operation files', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const output = createSplitModeOutput(target, {
      mode: OutputMode.TAGS_OPERATIONS,
      client: OutputClient.FETCH,
    });
    output.override.fetch.httpClientInjection = 'factory';

    await expect(
      writeTagsOperationsMode({
        ...createSplitModeProps(target),
        output,
        needSchema: false,
      }),
    ).rejects.toThrow(/httpClientInjection: factory/);
  });

  it('rebases a relative importPath from the target directory onto the operation file', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const paths = await writeTagsOperationsMode({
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
        mode: OutputMode.TAGS_OPERATIONS,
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

describe('generateTargetForTagsOperations: per-tag angular.provideIn (issue #4425)', () => {
  it('uses the tag-level value for the header of each tag', async () => {
    const provideInByTag = new Map<string, unknown>();
    const baseProps = createSplitModeProps('petstore.ts');
    const output = createSplitModeOutput('petstore.ts', {
      mode: OutputMode.TAGS_OPERATIONS,
      client: OutputClient.ANGULAR,
    });
    output.override.angular.provideIn = 'root';
    output.override.tags = {
      Public: {
        angular: { ...output.override.angular, provideIn: false },
      },
      'Admin Reports': {
        angular: { ...output.override.angular, provideIn: 'any' },
      },
    };

    await generateTargetForTagsOperations(
      {
        ...baseProps.builder,
        header: async ({ tag, provideIn }) => {
          provideInByTag.set(tag ?? '', provideIn);
          return { implementation: '', implementationMock: '' };
        },
        operations: {
          getPlans: createSplitModeOperation({
            tags: ['Public'],
            operationName: 'getPlans',
          }),
          listReports: createSplitModeOperation({
            tags: ['Admin Reports'],
            operationName: 'listReports',
          }),
          listUsers: createSplitModeOperation({
            tags: ['Users'],
            operationName: 'listUsers',
          }),
        },
      },
      output,
    );

    expect(provideInByTag.get('public')).toBe(false);
    expect(provideInByTag.get('admin-reports')).toBe('any');
    expect(provideInByTag.get('users')).toBe('root');
  });
});
