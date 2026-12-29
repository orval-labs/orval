import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createGeneratedFileCheck,
  noopReporter,
  OutputMode,
  type NormalizedOptions,
  type OpenApiDocument,
  SupportedFormatter,
  withGeneratedFileCheck,
  withReporter,
  type WriteSpecBuilder,
} from '@orval/core';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';

const { MockExecaError } = vi.hoisted(() => ({
  MockExecaError: class MockExecaError extends Error {
    code?: string;
    constructor(message: string) {
      super(message);
      this.name = 'ExecaError';
    }
  },
}));

vi.mock('execa', () => ({
  execa: vi.fn(),
  ExecaError: MockExecaError,
}));

vi.mock('./formatters/prettier', () => ({
  formatWithPrettier: vi.fn(),
  createPrettierFileTransform: vi.fn(),
}));

import { execa } from 'execa';

import { createTestContextSpec } from '../../core/src/test-utils';
import {
  createPrettierFileTransform,
  formatWithPrettier,
} from './formatters/prettier';
import {
  createMarkdownPluginReader,
  getDocsOutputName,
  getDocsTypedocOptions,
  getTypedocImportErrorMessage,
  runFormatter,
  writeSpecs,
} from './write-specs';

const mockedExeca = vi.mocked(execa);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('runFormatter', () => {
  const paths = ['/tmp/a.ts', '/tmp/b.ts'];

  it('calls oxfmt with paths directly', async () => {
    mockedExeca.mockResolvedValueOnce(undefined as never);
    await runFormatter(SupportedFormatter.OXFMT, paths);
    expect(mockedExeca).toHaveBeenCalledWith('oxfmt', paths);
  });

  it('calls biome check --write with paths', async () => {
    mockedExeca.mockResolvedValueOnce(undefined as never);
    await runFormatter(SupportedFormatter.BIOME, paths);
    expect(mockedExeca).toHaveBeenCalledWith('biome', [
      'check',
      '--write',
      ...paths,
    ]);
  });

  it('delegates to formatWithPrettier for prettier', async () => {
    const { formatWithPrettier } = await import('./formatters/prettier');
    await runFormatter(SupportedFormatter.PRETTIER, paths);
    expect(formatWithPrettier).toHaveBeenCalledWith(paths);
    expect(mockedExeca).not.toHaveBeenCalled();
  });

  it('does nothing when formatter is undefined', async () => {
    await runFormatter(undefined, paths);
    expect(mockedExeca).not.toHaveBeenCalled();
  });

  it.each([SupportedFormatter.BIOME, SupportedFormatter.OXFMT])(
    'does not run %s without paths',
    async (formatter) => {
      await runFormatter(formatter, []);
      expect(mockedExeca).not.toHaveBeenCalled();
    },
  );

  it('logs a warning when binary is not found (ENOENT)', async () => {
    const warn = vi.fn();
    const error = new MockExecaError('spawn oxfmt ENOENT');
    error.code = 'ENOENT';
    mockedExeca.mockRejectedValueOnce(error);

    await withReporter({ ...noopReporter, warn }, () =>
      runFormatter(SupportedFormatter.OXFMT, paths),
    );

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        // oxlint-disable-next-line typescript/no-unsafe-assignment
        message: expect.stringContaining('oxfmt not found'),
      }),
    );
  });
});

describe('getTypedocImportErrorMessage', () => {
  it.each([undefined, '5.9.3', '6.0.3'])(
    'asks to install TypeDoc when typescript is %s',
    (version) => {
      expect(getTypedocImportErrorMessage(version)).toBe(
        'Install `typedoc` and `typedoc-plugin-markdown` to use the `docs` output option.',
      );
    },
  );

  it.each(['7.0.2', '7.1.0-beta'])(
    'explains that TypeDoc does not support typescript %s',
    (version) => {
      const message = getTypedocImportErrorMessage(version);
      expect(message).toContain('does not support TypeScript 7');
      expect(message).toContain(`typescript@${version}`);
      expect(message).toContain(
        'https://github.com/TypeStrong/typedoc/issues/3098',
      );
    },
  );
});

describe('getDocsTypedocOptions', () => {
  const entryPoints = ['/tmp/petstore.ts'];

  it('adds the markdown plugin and keeps the user plugins', () => {
    const options = getDocsTypedocOptions(entryPoints, {
      plugin: ['typedoc-plugin-coverage'],
    });

    expect(options.plugin).toEqual([
      'typedoc-plugin-markdown',
      'typedoc-plugin-coverage',
    ]);
    expect(options.entryPoints).toEqual(entryPoints);
  });

  it('does not add the markdown plugin two times', () => {
    const options = getDocsTypedocOptions(entryPoints, {
      plugin: ['typedoc-plugin-markdown'],
    });

    expect(options.plugin).toEqual(['typedoc-plugin-markdown']);
  });

  it('does not set a theme, thus the user config stays authoritative', () => {
    expect(getDocsTypedocOptions(entryPoints, {})).not.toHaveProperty('theme');
    expect(getDocsTypedocOptions(entryPoints, { theme: 'default' }).theme).toBe(
      'default',
    );
  });

  it('lets the user config override skipErrorChecking', () => {
    expect(getDocsTypedocOptions(entryPoints, {}).skipErrorChecking).toBe(true);
    expect(
      getDocsTypedocOptions(entryPoints, { skipErrorChecking: false })
        .skipErrorChecking,
    ).toBe(false);
  });

  it('defaults logLevel to None so TypeDoc stays quiet during bootstrap', () => {
    expect(getDocsTypedocOptions(entryPoints, {}).logLevel).toBe('None');
    expect(
      getDocsTypedocOptions(entryPoints, { logLevel: 'Verbose' }).logLevel,
    ).toBe('Verbose');
  });

  it('converts Windows entry-point separators so TypeDoc globs accept them', () => {
    expect(
      getDocsTypedocOptions(['C:\\tmp\\petstore.ts'], {}).entryPoints,
    ).toEqual(['C:/tmp/petstore.ts']);
  });
});

describe('getDocsOutputName', () => {
  it('uses the markdown output for the markdown theme', () => {
    expect(getDocsOutputName('markdown')).toBe('markdown');
  });

  it('uses the html output for all other themes', () => {
    expect(getDocsOutputName('default')).toBe('html');
    expect(getDocsOutputName('custom-theme')).toBe('html');
    expect(getDocsOutputName(undefined)).toBe('html');
  });
});

describe('createMarkdownPluginReader', () => {
  const makeContainer = (initialPlugins?: string[]) => {
    const values: Record<string, unknown> = {};
    if (initialPlugins) {
      values.plugin = initialPlugins;
    }
    return {
      isSet: vi.fn((name: string) => name in values),
      getValue: vi.fn((name: string) => values[name]),
      setValue: vi.fn((name: string, value: unknown) => {
        values[name] = value;
      }),
    };
  };

  it('appends the markdown plugin when it is missing', async () => {
    const reader = createMarkdownPluginReader();
    const container = makeContainer(['typedoc-plugin-coverage']);

    // oxlint-disable-next-line eslint/no-empty-function
    await reader.read(container as never, undefined as never, '', () => {});

    expect(container.setValue).toHaveBeenCalledWith('plugin', [
      'typedoc-plugin-coverage',
      'typedoc-plugin-markdown',
    ]);
  });

  it('does not touch the plugin list when the markdown plugin is already present', async () => {
    const reader = createMarkdownPluginReader();
    const container = makeContainer(['typedoc-plugin-markdown']);

    // oxlint-disable-next-line eslint/no-empty-function
    await reader.read(container as never, undefined as never, '', () => {});

    expect(container.setValue).not.toHaveBeenCalled();
  });

  it('handles a config that never set the plugin option at all', async () => {
    const reader = createMarkdownPluginReader();
    const container = makeContainer();

    // oxlint-disable-next-line eslint/no-empty-function
    await reader.read(container as never, undefined as never, '', () => {});

    expect(container.setValue).toHaveBeenCalledWith('plugin', [
      'typedoc-plugin-markdown',
    ]);
  });
});

// Regression test for a real TypeDoc bootstrap: when a user-supplied
// `configPath` (typedoc.json) declares its own `plugin` list that omits
// `typedoc-plugin-markdown`, TypeDoc's built-in `TypeDocReader` overwrites
// the `plugin` option we pass in *before* plugins are loaded. Without
// re-asserting the markdown plugin via a higher-order reader (see
// `createMarkdownPluginReader`), the `markdown` output is never registered
// and generation fails once the `markdown` theme/output is requested.
describe('typedoc bootstrap with a configPath that omits the markdown plugin', () => {
  it('still produces markdown output', async () => {
    const { Application, PackageJsonReader, TSConfigReader, TypeDocReader } =
      await import('typedoc');

    const tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-typedoc-'),
    );
    try {
      const entryFile = path.join(tmpDir, 'index.ts');
      await fs.promises.writeFile(
        entryFile,
        'export interface Foo {\n  bar: string;\n}\n',
      );
      await fs.promises.writeFile(
        path.join(tmpDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true },
          files: ['index.ts'],
        }),
      );

      const configFile = path.join(tmpDir, 'typedoc.json');
      // Deliberately omits `typedoc-plugin-markdown` to reproduce the bug.
      await fs.promises.writeFile(
        configFile,
        JSON.stringify({
          plugin: ['typedoc-plugin-coverage'],
        }),
      );

      const outDir = path.join(tmpDir, 'docs');

      const options = getDocsTypedocOptions([entryFile], {
        options: configFile,
        tsconfig: path.join(tmpDir, 'tsconfig.json'),
        theme: 'markdown',
        out: outDir,
      });

      const app = await Application.bootstrapWithPlugins(options, [
        new TypeDocReader(),
        new PackageJsonReader(),
        new TSConfigReader(),
        createMarkdownPluginReader(),
      ]);
      app.options.setValue('readme', 'none');

      const project = await app.convert();
      expect(project).toBeTruthy();

      app.outputs.setDefaultOutputName(
        getDocsOutputName(app.options.getValue('theme')),
      );

      // oxlint-disable-next-line typescript/no-non-null-assertion
      await expect(app.generateOutputs(project!)).resolves.not.toThrow();

      const files = await fs.promises.readdir(outDir);
      expect(files.length).toBeGreaterThan(0);
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('writeSpecs', () => {
  it('does not rewrite unchanged extra files', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-extra-file-'),
    );
    const filePath = path.join(root, 'context.ts');
    const builder = {
      operations: {},
      verbOptions: {},
      schemas: [],
      title: vi.fn(),
      header: vi.fn(),
      footer: vi.fn(),
      imports: vi.fn(),
      importsMock: vi.fn(),
      extraFiles: [{ path: filePath, content: 'export const context = {};\n' }],
      info: { title: 'Extra files', version: '1.0.0' },
      target: '',
      spec: {
        openapi: '3.1.0',
        info: { title: 'Test', version: '1.0.0' },
        paths: {},
      } satisfies OpenApiDocument,
    } satisfies WriteSpecBuilder;
    const options = {
      output: createTestContextSpec({
        output: {
          target: '',
          docs: false,
          formatter: undefined,
        },
        override: { header: false },
      }).output,
      input: {
        target: '',
        override: {},
        unsafeDisableValidation: false,
      },
      hooks: {},
    } satisfies NormalizedOptions;

    try {
      await writeSpecs(builder, root, options);
      const past = new Date('2020-01-01T00:00:00.000Z');
      await fs.promises.utimes(filePath, past, past);

      await writeSpecs(builder, root, options);

      expect((await fs.promises.stat(filePath)).mtimeMs).toBe(past.getTime());
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['active', (content: string) => Promise.resolve(content), 0],
    ['unavailable', undefined, 1],
  ] as const)(
    'runs the prettier post-pass only when the write-time transform is unavailable (%s)',
    async (_, transform, postPassCalls) => {
      vi.mocked(createPrettierFileTransform).mockResolvedValue(transform);
      const root = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), 'orval-prettier-pass-'),
      );
      const builder = {
        operations: {},
        verbOptions: {},
        schemas: [],
        title: vi.fn(),
        header: vi.fn(),
        footer: vi.fn(),
        imports: vi.fn(),
        importsMock: vi.fn(),
        extraFiles: [],
        info: { title: 'Prettier', version: '1.0.0' },
        target: '',
        spec: {
          openapi: '3.1.0',
          info: { title: 'Test', version: '1.0.0' },
          paths: {},
        } satisfies OpenApiDocument,
      } satisfies WriteSpecBuilder;
      const options = {
        output: createTestContextSpec({
          output: {
            target: path.join(root, 'endpoints.ts'),
            docs: false,
            formatter: SupportedFormatter.PRETTIER,
          },
          override: { header: false },
        }).output,
        input: {
          target: '',
          override: {},
          unsafeDisableValidation: false,
        },
        hooks: {},
      } satisfies NormalizedOptions;

      try {
        await writeSpecs(builder, root, options);

        expect(formatWithPrettier).toHaveBeenCalledTimes(postPassCalls);
      } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
      }
    },
  );

  describe.each([SupportedFormatter.BIOME, SupportedFormatter.OXFMT] as const)(
    'with the %s formatter',
    (formatter) => {
      const RAW = 'export const context={a:1}\n';
      const FORMATTED = 'export const context = { a: 1 };\n';

      const setup = async () => {
        const root = await fs.promises.mkdtemp(
          path.join(os.tmpdir(), 'orval-stdin-format-'),
        );
        const filePath = path.join(root, 'context.ts');
        const builder = {
          operations: {},
          verbOptions: {},
          schemas: [],
          title: vi.fn(),
          header: vi.fn(),
          footer: vi.fn(),
          imports: vi.fn(),
          importsMock: vi.fn(),
          extraFiles: [{ path: filePath, content: RAW }],
          info: { title: 'Stdin', version: '1.0.0' },
          target: '',
          spec: {
            openapi: '3.1.0',
            info: { title: 'Test', version: '1.0.0' },
            paths: {},
          } satisfies OpenApiDocument,
        } satisfies WriteSpecBuilder;
        const options = {
          output: createTestContextSpec({
            output: {
              target: '',
              docs: false,
              formatter,
            },
            override: { header: false },
          }).output,
          input: {
            target: '',
            override: {},
            unsafeDisableValidation: false,
          },
          hooks: {},
        } satisfies NormalizedOptions;
        return { root, filePath, builder, options };
      };

      it('formats each file over stdin during a check and writes nothing', async () => {
        mockedExeca.mockResolvedValueOnce({ stdout: FORMATTED } as never);
        const { root, filePath, builder, options } = await setup();
        const check = createGeneratedFileCheck();

        try {
          await withGeneratedFileCheck(check, () =>
            writeSpecs(builder, root, options),
          );

          expect(check.files.get(path.resolve(filePath))).toBe(FORMATTED);
          expect(mockedExeca).toHaveBeenCalledTimes(1);
          expect(mockedExeca).toHaveBeenCalledWith(
            formatter,
            expect.arrayContaining([expect.stringContaining(filePath)]),
            { input: RAW, stripFinalNewline: false },
          );
          expect(fs.existsSync(filePath)).toBe(false);
        } finally {
          await fs.promises.rm(root, { recursive: true, force: true });
        }
      });

      it('formats the written files on disk outside a check', async () => {
        mockedExeca.mockResolvedValueOnce(undefined as never);
        const { root, filePath, builder, options } = await setup();

        try {
          await writeSpecs(builder, root, options);

          expect(await fs.promises.readFile(filePath, 'utf8')).toBe(RAW);
          expect(mockedExeca).toHaveBeenCalledTimes(1);
          expect(mockedExeca).toHaveBeenCalledWith(
            formatter,
            expect.arrayContaining([filePath]),
          );
        } finally {
          await fs.promises.rm(root, { recursive: true, force: true });
        }
      });

      const withFactories = (
        builder: WriteSpecBuilder,
        options: NormalizedOptions,
        root: string,
        factoryMode: 'split' | 'single-split',
      ) =>
        ({
          builder: {
            ...builder,
            schemas: [
              {
                name: 'Pet',
                model: 'export interface Pet {}\n',
                imports: [],
                factory: 'export const createPet = (): Pet => ({});\n',
                factoryImports: [],
                factoryMode,
              },
            ],
          },
          options: {
            ...options,
            output: {
              ...options.output,
              schemas: path.join(root, 'model'),
              factoryMethods: {
                functionNamePrefix: 'create',
                mode: factoryMode,
                outputDirectory: path.join(root, 'factories'),
                includeOptionalProperty: true,
              },
            },
          },
        }) satisfies { builder: WriteSpecBuilder; options: NormalizedOptions };

      const formattedPaths = () =>
        mockedExeca.mock.calls.flatMap(([, args]) => (args ?? []) as string[]);

      it('formats a factory directory that holds only generated files', async () => {
        mockedExeca.mockResolvedValueOnce(undefined as never);
        const setupResult = await setup();
        const { root } = setupResult;
        const { builder, options } = withFactories(
          setupResult.builder,
          setupResult.options,
          root,
          'split',
        );

        try {
          await writeSpecs(builder, root, options);

          expect(formattedPaths()).toContain(path.join(root, 'factories'));
        } finally {
          await fs.promises.rm(root, { recursive: true, force: true });
        }
      });

      it('formats only the generated factory files next to user files', async () => {
        mockedExeca.mockResolvedValueOnce(undefined as never);
        const setupResult = await setup();
        const { root } = setupResult;
        const { builder, options } = withFactories(
          setupResult.builder,
          setupResult.options,
          root,
          'split',
        );
        const factoryDirectory = path.join(root, 'factories');
        const userFile = path.join(factoryDirectory, 'helpers.ts');
        await fs.promises.mkdir(factoryDirectory);
        await fs.promises.writeFile(userFile, 'export const helper = 1;\n');

        try {
          await writeSpecs(builder, root, options);

          expect(formattedPaths()).toContain(
            path.join(factoryDirectory, 'pet.factory.ts'),
          );
          expect(formattedPaths()).not.toContain(userFile);
          expect(formattedPaths()).not.toContain(factoryDirectory);
        } finally {
          await fs.promises.rm(root, { recursive: true, force: true });
        }
      });

      it('lists factory files rather than a factory directory that holds other output', async () => {
        mockedExeca.mockResolvedValueOnce(undefined as never);
        const setupResult = await setup();
        const { root } = setupResult;
        const prepared = withFactories(
          setupResult.builder,
          setupResult.options,
          root,
          'split',
        );
        const options = {
          ...prepared.options,
          output: {
            ...prepared.options.output,
            factoryMethods: {
              ...prepared.options.output.factoryMethods,
              outputDirectory: root,
            },
          },
        } satisfies NormalizedOptions;

        try {
          await writeSpecs(prepared.builder, root, options);

          expect(formattedPaths()).toContain(path.join(root, 'pet.factory.ts'));
          expect(formattedPaths()).not.toContain(root);
        } finally {
          await fs.promises.rm(root, { recursive: true, force: true });
        }
      });

      it('adds no factory path when factories go to the schemas directory', async () => {
        mockedExeca.mockResolvedValue(undefined as never);
        const setupResult = await setup();
        const { root } = setupResult;
        const prepared = withFactories(
          setupResult.builder,
          setupResult.options,
          root,
          'split',
        );
        const schemasDirectory = path.join(root, 'model');
        const options = {
          ...prepared.options,
          output: {
            ...prepared.options.output,
            factoryMethods: {
              ...prepared.options.output.factoryMethods,
              outputDirectory: schemasDirectory,
            },
          },
        } satisfies NormalizedOptions;

        try {
          await writeSpecs(prepared.builder, root, options);

          expect(mockedExeca).toHaveBeenCalledTimes(1);
          expect(
            formattedPaths().filter((arg) => arg.startsWith(schemasDirectory)),
          ).toEqual([schemasDirectory]);
        } finally {
          mockedExeca.mockReset();
          await fs.promises.rm(root, { recursive: true, force: true });
        }
      });

      it('formats many factory files in batches', async () => {
        mockedExeca.mockResolvedValue(undefined as never);
        const setupResult = await setup();
        const { root } = setupResult;
        const prepared = withFactories(
          setupResult.builder,
          setupResult.options,
          root,
          'split',
        );
        const factoryDirectory = path.join(root, 'factories');
        await fs.promises.mkdir(factoryDirectory);
        await fs.promises.writeFile(path.join(factoryDirectory, 'own.ts'), '');
        const builder = {
          ...prepared.builder,
          schemas: Array.from({ length: 120 }, (_, index) => ({
            name: `Pet${index}`,
            model: `export interface Pet${index} {}\n`,
            imports: [],
            factory: `export const createPet${index} = (): Pet${index} => ({});\n`,
            factoryImports: [],
            factoryMode: 'split' as const,
          })),
        } satisfies WriteSpecBuilder;

        try {
          await writeSpecs(builder, root, prepared.options);

          const factoryCalls = mockedExeca.mock.calls
            .map(([, args]) => (args ?? []) as string[])
            .filter((args) =>
              args.some((arg) => arg.startsWith(factoryDirectory)),
            );
          expect(factoryCalls.length).toBeGreaterThan(1);
          for (const args of factoryCalls) {
            expect(
              args.filter((arg) => arg.startsWith(factoryDirectory)).length,
            ).toBeLessThanOrEqual(50);
          }
          expect(
            factoryCalls.flat().filter((arg) => arg.endsWith('.factory.ts')),
          ).toHaveLength(120);
        } finally {
          mockedExeca.mockReset();
          await fs.promises.rm(root, { recursive: true, force: true });
        }
      });
    },
  );

  it.each([
    ['writes a schemas file for', { Pet: { type: 'object' } }, true],
    ['writes no schemas file without', undefined, false],
  ] as const)(
    '%s component schemas with reusable valibot schemas',
    async (_name, schemas, written) => {
      const root = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), 'orval-valibot-empty-'),
      );
      const builder = {
        operations: {},
        verbOptions: {},
        schemas: [],
        title: vi.fn(),
        header: vi.fn(),
        footer: vi.fn(),
        imports: vi.fn(),
        importsMock: vi.fn(),
        extraFiles: [],
        info: { title: 'Valibot', version: '1.0.0' },
        target: '',
        spec: {
          openapi: '3.1.0',
          info: { title: 'Test', version: '1.0.0' },
          paths: {},
          ...(schemas ? { components: { schemas } } : {}),
        } satisfies OpenApiDocument,
      } satisfies WriteSpecBuilder;
      const options = {
        output: createTestContextSpec({
          output: {
            target: path.join(root, 'endpoints.ts'),
            mode: OutputMode.SPLIT,
            client: 'valibot',
            docs: false,
            formatter: undefined,
            override: { valibot: { generateReusableSchemas: true } },
          },
          override: { header: false },
        }).output,
        input: {
          target: '',
          override: {},
          unsafeDisableValidation: false,
        },
        hooks: {},
      } satisfies NormalizedOptions;

      try {
        await writeSpecs(builder, root, options);

        expect(
          (await fs.promises.readdir(root)).includes('endpoints.schemas.ts'),
        ).toBe(written);
      } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ['writes a schemas file when an operation imports', true, true],
    ['writes no schemas file when no operation imports', false, false],
  ] as const)(
    '%s a component with reusable effect schemas',
    async (_name, imported, written) => {
      const root = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), 'orval-effect-empty-'),
      );
      const builder = {
        operations: {
          getPet: {
            imports: imported
              ? [{ name: 'Pet', schemaName: 'Pet', values: true }]
              : [],
            implementation: '',
            mockOutputs: [],
            tags: [],
            operationName: 'getPet',
          },
        },
        verbOptions: {},
        schemas: [],
        title: vi.fn(() =>
          Promise.resolve({ implementation: '', implementationMock: '' }),
        ),
        header: vi.fn(() =>
          Promise.resolve({ implementation: '', implementationMock: '' }),
        ),
        footer: vi.fn(() =>
          Promise.resolve({ implementation: '', implementationMock: '' }),
        ),
        imports: vi.fn(),
        importsMock: vi.fn(),
        extraFiles: [],
        info: { title: 'Effect', version: '1.0.0' },
        target: '',
        spec: {
          openapi: '3.1.0',
          info: { title: 'Test', version: '1.0.0' },
          paths: {},
          components: { schemas: { Pet: { type: 'object' } } },
        } satisfies OpenApiDocument,
      } satisfies WriteSpecBuilder;
      const options = {
        output: createTestContextSpec({
          output: {
            target: path.join(root, 'endpoints.ts'),
            mode: OutputMode.SPLIT,
            client: 'effect',
            docs: false,
            formatter: undefined,
            override: { effect: { generateReusableSchemas: true } },
          },
          override: { header: false },
        }).output,
        input: {
          target: '',
          override: {},
          unsafeDisableValidation: false,
        },
        hooks: {},
      } satisfies NormalizedOptions;

      try {
        await writeSpecs(builder, root, options);

        expect(
          (await fs.promises.readdir(root)).includes('endpoints.schemas.ts'),
        ).toBe(written);
      } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
      }
    },
  );
});
