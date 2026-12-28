import fs from 'node:fs';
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

import {
  createSplitModeBuilder,
  createSplitModeOperation,
  createSplitModeOutput,
  createSplitModeProps,
} from '../test-utils/split-modes';
import {
  OutputClient,
  type ClientFileBuilder,
  type GeneratorDependency,
  type GeneratorMutator,
  type GeneratorSchema,
  type WriteModeProps,
  OutputMockType,
  OutputMode,
} from '../types';
import { createSchemaOutputPlanForOutput } from './schema-output-plan';
import { writeSplitTagsMode } from './split-tags-mode';

// Regression coverage for https://github.com/orval-labs/orval/issues/2309
//
// When `client: 'zod'` is configured (or any other setup where `needSchema`
// is false), writeSplitTagsMode must not include a `*.schemas.ts` path in its
// return value. The path used to leak through, causing `afterAllFilesWrite`
// consumers like `eslint --fix` to crash on a file that was never written.

describe('writeSplitTagsMode — schemas path follows needSchema (#2309)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-mode-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('omits the *.schemas.ts path when needSchema is false', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, { mode: OutputMode.TAGS_SPLIT }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    expect(paths.some((p) => p.endsWith('.schemas.ts'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'petstore.schemas.ts'))).toBe(false);
  });

  it('returns the *.schemas.ts path when needSchema is true', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, { mode: OutputMode.TAGS_SPLIT }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: true });

    const schemasPath = path.join(tmpDir, 'petstore.schemas.ts');
    expect(paths).toContain(schemasPath);
    expect(fs.existsSync(schemasPath)).toBe(true);
  });

  // Regression coverage for https://github.com/orval-labs/orval/issues/3624.
  // A schemas directory whose name contains a dot (e.g. the idiomatic
  // `*.schemas` suffix) is misclassified as a file by `isDirectory`, which made
  // the relative import collapse to `../.` — an unresolvable specifier.
  it('imports from a dotted schemas directory without collapsing to "../." (#3624)', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const schemaPath = path.join(tmpDir, 'petstore.schemas');
    const builder = createSplitModeBuilder(target);
    builder.operations = {
      listPets: createSplitModeOperation({
        tags: ['Pets'],
        imports: [{ name: 'Pet' }],
        implementation: 'export type ListPetsResponse = Pet;',
      }),
    };
    builder.imports = async ({
      imports,
    }: {
      imports: readonly GeneratorDependency[];
    }) =>
      imports
        .map(
          ({ dependency, exports }: GeneratorDependency) =>
            `import type { ${exports.map((entry: { name: string }) => entry.name).join(', ')} } from '${dependency}';`,
        )
        .join('\n');

    const output = createSplitModeOutput(target, {
      client: OutputClient.ANGULAR,
      indexFiles: true,
      mode: OutputMode.TAGS_SPLIT,
      schemas: schemaPath,
    });
    const props = {
      ...createSplitModeProps(target),
      builder,
      output,
    };

    await writeSplitTagsMode({ ...props, needSchema: false });

    const content = await fs.promises.readFile(
      path.join(tmpDir, 'pets', 'pets.service.ts'),
      'utf8',
    );

    expect(content).toContain("from '../petstore.schemas'");
    expect(content).not.toContain("from '../.'");
  });

  // Companion to the test above: the mock files derive their schema import from
  // `schemasTarget`, which was *also* built via `getFileInfo(...).dirname` and
  // so collapsed a dotted schemas directory to its parent — emitting an import
  // like `../../<dir>` in the generated `*.msw.ts` instead of
  // `../petstore.schemas` (#3624).
  it('mock files import from a dotted schemas directory without collapsing to the parent (#3624)', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const schemaPath = path.join(tmpDir, 'petstore.schemas');
    const builder = createSplitModeBuilder(target);
    builder.operations = {
      listPets: createSplitModeOperation({
        tags: ['Pets'],
        mockOutputs: [
          {
            type: OutputMockType.MSW,
            implementation: {
              function: '',
              handler: '',
              handlerName: 'mockHandler',
            },
            imports: [{ name: 'Pet' }],
          },
        ],
      }),
    };
    builder.importsMock = ({
      imports,
    }: {
      imports: readonly GeneratorDependency[];
    }) =>
      imports
        .map(
          ({ dependency, exports }: GeneratorDependency) =>
            `import { ${exports.map((entry: { name: string }) => entry.name).join(', ')} } from '${dependency}';`,
        )
        .join('\n');

    const output = createSplitModeOutput(target, {
      client: OutputClient.ANGULAR,
      indexFiles: true,
      mode: OutputMode.TAGS_SPLIT,
      schemas: schemaPath,
      mock: {
        indexMockFiles: false,
        inline: false,
        generators: [{ type: OutputMockType.MSW }],
      },
    });
    const props = {
      ...createSplitModeProps(target),
      builder,
      output,
    };

    await writeSplitTagsMode({ ...props, needSchema: false });

    const mockContent = await fs.promises.readFile(
      path.join(tmpDir, 'pets', 'pets.msw.ts'),
      'utf8',
    );

    expect(mockContent).toContain("from '../petstore.schemas'");
    expect(mockContent).not.toContain("from '../../");
  });
});

// Regression coverage for https://github.com/orval-labs/orval/issues/3554
//
// `tags-split` mode used to throw when a function-form mock generator
// (ClientMockBuilder) was configured. The throw was originally added because
// function generators could not own a `path`. After #3537 introduced
// `mock.path` and normalized it into the shared config, function generators
// can rely on the shared `path` and the throw is no longer needed. They must
// now be treated as MSW, matching the other modes.

describe('writeSplitTagsMode — function generator is treated as MSW (#3554)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-mode-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not throw and emits the MSW mock file for a function generator', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        mock: {
          indexMockFiles: false,
          inline: false,
          generators: [
            () => ({
              imports: [],
              implementation: {
                function: '',
                handler: '',
                handlerName: 'mockHandler',
              },
            }),
          ],
        },
      }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    const mswMockPath = path.join(tmpDir, 'pets', 'pets.msw.ts');
    expect(paths).toContain(mswMockPath);
    expect(paths.some((p) => p.endsWith('index.msw.ts'))).toBe(false);
    expect(fs.existsSync(mswMockPath)).toBe(true);
  });
});

describe('writeSplitTagsMode — index mock barrel has deterministic tag order', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-mode-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('emits barrel exports in locale-sorted tag order even when I/O completes in reverse', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const mockDir = path.join(tmpDir, 'mocks');
    const baseProps = createSplitModeProps(target);

    const { writeGeneratedFile: originalWrite } = await import('./file');
    const writeSpy = vi.spyOn(await import('./file'), 'writeGeneratedFile');
    writeSpy.mockImplementation(async (filePath, content) => {
      if (filePath.includes(path.join(mockDir, 'health'))) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await originalWrite(filePath, content);
    });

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
          getAdmin: createSplitModeOperation({
            tags: ['admin'],
            operationName: 'getAdmin',
          }),
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        mock: {
          indexMockFiles: true,
          inline: false,
          path: mockDir,
          generators: [{ type: OutputMockType.MSW }],
        },
      }),
    };

    await writeSplitTagsMode({ ...props, needSchema: false });

    const indexMockPath = path.join(mockDir, 'index.msw.ts');
    expect(fs.existsSync(indexMockPath)).toBe(true);
    const content = fs.readFileSync(indexMockPath, 'utf8');
    const lines = content.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/getAdminMock/);
    expect(lines[1]).toMatch(/getHealthMock/);
    expect(lines[2]).toMatch(/getPetsMock/);
  });
});

// Regression coverage for https://github.com/orval-labs/orval/discussions/3596
//
// When `output.schemas` is unset, the schemas import specifier is derived from
// the target filename. Under `module: 'NodeNext' / 'node16'` the specifier must
// carry the runtime extension (`.js`), otherwise the emitted import won't
// resolve. The extension used to be stripped via `extension.replace(/\.ts$/, '')`;
// it now flows through `getImportExtension`. In `tags-split` the tag files live
// in a subdirectory so the relative specifier uses `../`.

describe('writeSplitTagsMode — schemas import extension follows tsconfig module', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-mode-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('appends .js to the schemas specifier under module: NodeNext', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const importsCalls: Array<{ imports: readonly GeneratorDependency[] }> = [];
    const baseProps = createSplitModeProps(target);
    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            imports: [{ name: 'Pet' }],
            implementation: 'export const listPets = (): Pet | null => null;',
          }),
        },
        imports: async (args: { imports: readonly GeneratorDependency[] }) => {
          importsCalls.push(args);
          return '';
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        schemas: undefined,
        tsconfig: { compilerOptions: { module: 'NodeNext' } },
      }),
    };

    await writeSplitTagsMode({ ...props, needSchema: false });

    expect(importsCalls.length).toBeGreaterThan(0);
    expect(importsCalls[0]?.imports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dependency: '../petstore.schemas.js' }),
      ]),
    );
  });

  it('keeps the schemas specifier extensionless without tsconfig', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const importsCalls: Array<{ imports: readonly GeneratorDependency[] }> = [];
    const baseProps = createSplitModeProps(target);
    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            imports: [{ name: 'Pet' }],
            implementation: 'export const listPets = (): Pet | null => null;',
          }),
        },
        imports: async (args: { imports: readonly GeneratorDependency[] }) => {
          importsCalls.push(args);
          return '';
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        schemas: undefined,
      }),
    };

    await writeSplitTagsMode({ ...props, needSchema: false });

    expect(importsCalls.length).toBeGreaterThan(0);
    expect(importsCalls[0]?.imports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dependency: '../petstore.schemas' }),
      ]),
    );
  });
});

// The mock index barrel must also honor the tsconfig module setting so
// NodeNext projects get `.js` extensions on the barrel re-exports.
describe('writeSplitTagsMode — mock barrel extension follows tsconfig', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-mode-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('appends .js to mock barrel re-exports under module: NodeNext', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const mockDir = path.join(tmpDir, 'mocks');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        tsconfig: { compilerOptions: { module: 'NodeNext' } },
        mock: {
          indexMockFiles: true,
          inline: false,
          path: mockDir,
          generators: [{ type: OutputMockType.MSW }],
        },
      }),
    };

    await writeSplitTagsMode({ ...props, needSchema: false });

    const indexMockPath = path.join(mockDir, 'index.msw.ts');
    expect(fs.existsSync(indexMockPath)).toBe(true);
    const content = fs.readFileSync(indexMockPath, 'utf8');
    expect(content).toContain("from './pets/pets.msw.js'");
  });
});

describe('writeSplitTagsMode — barrel index.ts at target root (#3553)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-barrel-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('writes index.ts when indexFiles and tagsSplitDeduplication are true', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        tagsSplitDeduplication: true,
      }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    const indexPath = path.join(tmpDir, 'index.ts');
    expect(paths).toContain(indexPath);
    expect(fs.existsSync(indexPath)).toBe(true);

    const content = fs.readFileSync(indexPath, 'utf8');
    expect(content).toContain("export * from './pets/pets'");
  });

  it('writes index.ts when indexFiles is true even with tagsSplitDeduplication off', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        tagsSplitDeduplication: false,
      }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    const indexPath = path.join(tmpDir, 'index.ts');
    expect(paths).toContain(indexPath);
    expect(fs.existsSync(indexPath)).toBe(true);

    const content = fs.readFileSync(indexPath, 'utf8');
    expect(content).toContain("export * from './pets/pets'");
    // No common-types file is written without deduplication, so the
    // barrel must not reference one.
    expect(content).not.toContain('common-types');
  });

  it('does not write index.ts when indexFiles is false', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: false,
        tagsSplitDeduplication: true,
      }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    const indexPath = path.join(tmpDir, 'index.ts');
    expect(paths).not.toContain(indexPath);
    expect(fs.existsSync(indexPath)).toBe(false);
  });

  it('includes index.ts in returned file list', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        tagsSplitDeduplication: true,
      }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    const indexPath = path.join(tmpDir, 'index.ts');
    expect(paths).toContain(indexPath);
  });

  it('writes index.ts when output.workspace is set (deduplication is disabled in workspaces)', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        tagsSplitDeduplication: true,
        workspace: path.join(tmpDir, 'workspace'),
      }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    const indexPath = path.join(tmpDir, 'index.ts');
    expect(paths).toContain(indexPath);
    expect(fs.existsSync(indexPath)).toBe(true);

    const content = fs.readFileSync(indexPath, 'utf8');
    expect(content).toContain("export * from './pets/pets'");
    expect(content).not.toContain('common-types');
  });

  it('does not write common-types.ts when no shared types are present', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const props = {
      ...createSplitModeProps(target),
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        tagsSplitDeduplication: true,
      }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    const commonTypesPath = path.join(tmpDir, 'common-types.ts');
    expect(paths).not.toContain(commonTypesPath);
    expect(fs.existsSync(commonTypesPath)).toBe(false);
  });

  it('writes common-types.ts when shared types are present', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);
    const props = {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        header: async () => ({
          implementation: '',
          implementationMock: '',
          sharedTypes: [
            {
              name: 'HTTPStatusCode2xx',
              exported: true,
              code: 'type HTTPStatusCode2xx = 200 | 201;',
            },
          ],
        }),
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        tagsSplitDeduplication: true,
      }),
    };

    const paths = await writeSplitTagsMode({ ...props, needSchema: false });

    const commonTypesPath = path.join(tmpDir, 'common-types.ts');
    expect(paths).toContain(commonTypesPath);
    expect(fs.existsSync(commonTypesPath)).toBe(true);

    const content = fs.readFileSync(commonTypesPath, 'utf8');
    expect(content).toContain('export type HTTPStatusCode2xx');

    const indexPath = path.join(tmpDir, 'index.ts');
    const indexContent = fs.readFileSync(indexPath, 'utf8');
    expect(indexContent).toContain('HTTPStatusCode2xx');
    expect(indexContent).toContain("from './common-types'");
  });
});

// The barrel is the only complete client entry point in `tags-split`, but it
// is built from the per-tag implementation files, which do not include the
// client extra files (Angular's `*.resource.ts` under `retrievalClient:
// 'both'`). Those are written separately by `writeSpecs`.

describe('writeSplitTagsMode — client extra files in the barrel', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-extra-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const sharedExports = {
    types: ['OrvalHttpResourceOptions', 'ResourceState'],
    values: ['toResourceState'],
  };

  const buildProps = (
    extraFiles: Pick<
      ClientFileBuilder,
      'path' | 'barrelExport' | 'sharedExports'
    >[],
  ): Omit<WriteModeProps, 'needSchema'> => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);
    return {
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation(),
          healthCheck: createSplitModeOperation({
            tags: ['health'],
            operationName: 'healthCheck',
          }),
        },
        extraFiles: extraFiles.map((file) => ({
          content: '',
          barrelExport: true,
          ...file,
        })),
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        indexFiles: true,
        tagsSplitDeduplication: true,
      }),
    } satisfies Omit<WriteModeProps, 'needSchema'>;
  };

  const readBarrel = () =>
    fs
      .readFileSync(path.join(tmpDir, 'index.ts'), 'utf8')
      .trimEnd()
      .split('\n');

  it('re-exports extra files, with duplicated names named from one file first', async () => {
    await writeSplitTagsMode({
      ...buildProps([
        { path: path.join(tmpDir, 'pets', 'pets.resource.ts'), sharedExports },
        {
          path: path.join(tmpDir, 'health', 'health.resource.ts'),
          sharedExports,
        },
      ]),
      needSchema: false,
    });

    expect(readBarrel()).toEqual([
      "export * from './health/health';",
      "export * from './pets/pets';",
      "export type { OrvalHttpResourceOptions, ResourceState } from './health/health.resource';",
      "export { toResourceState } from './health/health.resource';",
      "export * from './health/health.resource';",
      "export * from './pets/pets.resource';",
    ]);
  });

  it('only re-exports tags that actually produced an extra file', async () => {
    // A mutation-only tag gets no resource file, so a barrel derived from tag
    // names rather than from emitted paths would export a file that is never
    // written.
    await writeSplitTagsMode({
      ...buildProps([
        { path: path.join(tmpDir, 'pets', 'pets.resource.ts'), sharedExports },
      ]),
      needSchema: false,
    });

    const barrel = readBarrel();
    expect(barrel).toContain("export * from './pets/pets.resource';");
    expect(barrel).not.toContain("export * from './health/health.resource';");
    // A single extra file is unambiguous, so nothing is re-exported by name.
    expect(barrel.join('\n')).not.toContain('export type {');
    expect(barrel.join('\n')).not.toContain('export {');
  });

  it('ignores extra files written outside the client directory', async () => {
    await writeSplitTagsMode({
      ...buildProps([
        {
          path: path.join(tmpDir, '..', 'somewhere-else.resource.ts'),
          sharedExports,
        },
      ]),
      needSchema: false,
    });

    expect(readBarrel().join('\n')).not.toContain('somewhere-else');
  });

  it('ignores an extra file that does not set barrelExport', async () => {
    // Other generators put internal files in `extraFiles`. The mcp `server.ts`
    // even starts a transport at module level, so an import must not reach it.
    await writeSplitTagsMode({
      ...buildProps([
        { path: path.join(tmpDir, 'server.ts'), barrelExport: false },
        { path: path.join(tmpDir, 'pets', 'pets.resource.ts') },
      ]),
      needSchema: false,
    });

    const barrel = readBarrel().join('\n');
    expect(barrel).not.toContain('server');
    expect(barrel).toContain("export * from './pets/pets.resource';");
  });
});

describe('writeSplitTagsMode — routes mock schema imports through schemaOutputPlan (#3967)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('mock file schema imports match the routed client imports', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const importsMockCalls: Array<{ imports: readonly GeneratorDependency[] }> =
      [];
    const petSchemaLocal: GeneratorSchema = {
      name: 'Pet',
      model: 'export type Pet = { id: number };',
      imports: [],
      schema: { type: 'object', properties: { id: { type: 'integer' } } },
    };
    const petTypeSchemaLocal: GeneratorSchema = {
      name: 'PetType',
      model: "export type PetType = 'dog' | 'cat' | 'bird';",
      imports: [],
      schema: { type: 'string', enum: ['dog', 'cat', 'bird'] },
    };

    const builder = createSplitModeBuilder(target);
    builder.schemas = [petSchemaLocal, petTypeSchemaLocal];
    builder.operations = {
      listPets: createSplitModeOperation({
        tags: ['pets'],
        operationName: 'listPets',
        mockOutputs: [
          {
            type: OutputMockType.MSW,
            implementation: {
              function: '',
              handler: '',
              handlerName: 'mockHandler',
            },
            imports: [{ name: 'Pet' }, { name: 'PetType' }],
          },
        ],
      }),
    };
    builder.importsMock = (args: {
      imports: readonly GeneratorDependency[];
    }) => {
      importsMockCalls.push(args);
      return '';
    };

    const output = createSplitModeOutput(target, {
      mode: OutputMode.TAGS_SPLIT,
      indexFiles: false,
      schemas: {
        path: path.join(tmpDir, 'model'),
        type: 'typescript',
        splitByTags: false,
        routes: { default: 'models', enum: 'enums' },
      },
      mock: {
        indexMockFiles: false,
        inline: false,
        generators: [{ type: OutputMockType.MSW }],
      },
    });
    const props = {
      ...createSplitModeProps(target),
      builder,
      output,
    };

    await writeSplitTagsMode({
      ...props,
      needSchema: true,
      schemaOutputPlan: createSchemaOutputPlanForOutput(
        [petSchemaLocal, petTypeSchemaLocal],
        output,
        undefined,
      ),
    });

    const petImports = importsMockCalls
      .flatMap((call) => call.imports)
      .filter((dep) => dep.exports.some((entry) => entry.name === 'Pet'));
    expect(petImports.length).toBeGreaterThan(0);
    for (const dep of petImports) {
      expect(dep.dependency).toContain('models/pet');
    }
    const petTypeImports = importsMockCalls
      .flatMap((call) => call.imports)
      .filter((dep) => dep.exports.some((entry) => entry.name === 'PetType'));
    expect(petTypeImports.length).toBeGreaterThan(0);
    for (const dep of petTypeImports) {
      expect(dep.dependency).toContain('enums/petType');
    }
  });
});

// A configured `paramsSerializer` is attached to every operation, so each tag
// bucket carries it even when no operation in that bucket has query params.
// The import must only be written to files whose code calls the serializer,
// or `noUnusedLocals` fails on every service without query params.
describe('writeSplitTagsMode — paramsSerializer import follows usage', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-mode-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('imports the serializer only into tag files that call it', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const paramsSerializer: GeneratorMutator = {
      name: 'customParamsSerializer',
      path: '../serializer',
      default: false,
      hasErrorType: false,
      errorTypeName: 'ErrorType',
      hasSecondArg: false,
      hasThirdArg: false,
      isHook: false,
    };
    const builder = {
      ...createSplitModeBuilder(target),
      operations: {
        listThings: createSplitModeOperation({
          tags: ['things'],
          operationName: 'listThings',
          implementation:
            'export const listThings = (params) => customParamsSerializer(params);',
          paramsSerializer,
        }),
        getOther: createSplitModeOperation({
          tags: ['others'],
          operationName: 'getOther',
          implementation: 'export const getOther = (id) => id;',
          paramsSerializer,
        }),
      },
    };
    const props = {
      ...createSplitModeProps(target),
      builder,
      output: createSplitModeOutput(target, { mode: OutputMode.TAGS_SPLIT }),
    };

    await writeSplitTagsMode({ ...props, needSchema: false });

    const importLine =
      "import { customParamsSerializer } from '../../serializer';";
    const things = fs.readFileSync(
      path.join(tmpDir, 'things', 'things.ts'),
      'utf8',
    );
    const others = fs.readFileSync(
      path.join(tmpDir, 'others', 'others.ts'),
      'utf8',
    );
    expect(things).toContain(importLine);
    expect(others).not.toContain(importLine);
  });
});

describe('writeSplitTagsMode - shared schemas file is generated once', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orval-split-tags-mode-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps relative import paths with a custom fileExtension (#5041)', async () => {
    const target = path.join(tmpDir, 'petstore.gen.ts');
    const baseProps = createSplitModeProps(target);
    const dependencies: string[] = [];

    await writeSplitTagsMode({
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation({
            imports: [
              { name: 'apiBase', importPath: '../helpers/api-base' },
              // Generated imports already have the import extension.
              { name: 'BASE_URL', importPath: './petstore.base-url.gen' },
            ],
          }),
        },
        imports: async ({ imports }) => {
          dependencies.push(...imports.map(({ dependency }) => dependency));
          return '';
        },
      },
      output: createSplitModeOutput(target, {
        mode: OutputMode.TAGS_SPLIT,
        fileExtension: '.gen.ts',
      }),
      needSchema: false,
    });

    expect(dependencies).toContain('../../helpers/api-base');
    expect(dependencies).toContain('../petstore.base-url.gen');
  });

  it('calls generateSchemasInline once for several tags', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);
    const generateSchemasInline = vi.fn(() => 'export const Pet = 1;\n');

    await writeSplitTagsMode({
      ...baseProps,
      builder: {
        ...baseProps.builder,
        operations: {
          listPets: createSplitModeOperation(),
          healthCheck: createSplitModeOperation({
            tags: ['health'],
            operationName: 'healthCheck',
          }),
        },
      },
      output: createSplitModeOutput(target, { mode: OutputMode.TAGS_SPLIT }),
      needSchema: true,
      generateSchemasInline,
    });

    expect(generateSchemasInline).toHaveBeenCalledTimes(1);
  });

  it('writes the shared schemas file when there are no operations', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const paths = await writeSplitTagsMode({
      ...baseProps,
      builder: { ...baseProps.builder, operations: {} },
      output: createSplitModeOutput(target, { mode: OutputMode.TAGS_SPLIT }),
      needSchema: true,
      generateSchemasInline: () => 'export const Pet = 1;\n',
    });

    const schemasFile = path.join(tmpDir, 'petstore.schemas.ts');
    expect(fs.readFileSync(schemasFile, 'utf8')).toContain(
      'export const Pet = 1;',
    );
    expect(paths).toContain(schemasFile);
  });

  it('writes no schemas file for a spec without operations and without inline schemas', async () => {
    const target = path.join(tmpDir, 'petstore.ts');
    const baseProps = createSplitModeProps(target);

    const paths = await writeSplitTagsMode({
      ...baseProps,
      builder: { ...baseProps.builder, operations: {} },
      output: createSplitModeOutput(target, { mode: OutputMode.TAGS_SPLIT }),
      needSchema: true,
    });

    expect(fs.existsSync(path.join(tmpDir, 'petstore.schemas.ts'))).toBe(false);
    expect(paths).not.toContain(path.join(tmpDir, 'petstore.schemas.ts'));
  });
});
