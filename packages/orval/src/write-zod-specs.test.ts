import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createSchemaOutputPlan, NamingConvention } from '@orval/core';
import { describe, expect, it } from 'vite-plus/test';

import {
  addFormatTypeImports,
  buildSiblingImports,
  generateZodSchemasInline,
  writeZodSchemaRoutesBarrel,
  writeZodSchemas,
  writeZodSchemasFromVerbs,
  writeZodSchemasSingle,
} from './write-zod-specs';

type WriteZodSchemasFromVerbsContext = Parameters<
  typeof writeZodSchemasFromVerbs
>[5];

interface MinimalVerbsContext {
  output: {
    override: {
      useDates?: boolean;
      zod: {
        dateTimeOptions?: Record<string, unknown>;
        timeOptions?: Record<string, unknown>;
      };
    };
  };
  spec: unknown;
  target: string;
  workspace: string;
}
const createOutputOptions = (): Parameters<typeof writeZodSchemas>[4] =>
  ({
    namingConvention: 'PascalCase',
    indexFiles: true,
    override: {
      // Mirrors the normalized defaults the real pipeline supplies; the
      // recursive-schema TS-type generation (`resolveValue`) reads these.
      components: {
        schemas: { suffix: '', itemSuffix: 'Item' },
      },
      zod: {
        variant: 'classic',
        version: 'auto',
        strict: {
          body: true,
        },
        generate: {
          param: true,
          body: true,
          query: true,
          header: true,
          response: true,
        },
        coerce: {
          body: false,
        },
      },
    },
  }) as Parameters<typeof writeZodSchemas>[4];

/** Exercise the normalized Zod override that the writer must forward. */
const createOptionsWithSchemaExtension = (): Parameters<
  typeof writeZodSchemas
>[4] => {
  const options = createOutputOptions();
  options.override.zod.schemaExtension = [
    {
      type: 'string',
      format: '',
      validatorsGenerator: (schema) => {
        const marker =
          schema.type === 'string' ? 'extension-marker' : 'wrong-type-marker';
        return {
          callable: (value: unknown) =>
            typeof value === 'string' && value.startsWith(marker),
          bindings: { marker },
        };
      },
    },
  ];
  return options;
};

/** External symbols remain referenced by name in emitted refinement functions. */
const validateImportedValue = (value: unknown): boolean =>
  typeof value === 'string';
const importedValidatorNamespace = {
  check: (value: unknown): boolean => value !== undefined,
};
const importedDefaultValidator = (value: unknown): boolean => value !== null;

const createOptionsWithImportBindings = (): Parameters<
  typeof writeZodSchemas
>[4] => {
  const options = createOutputOptions();
  options.override.zod.schemaExtension = [
    {
      type: 'string',
      format: '',
      validatorsGenerator: () => ({
        callable: (value: unknown) => validateImportedValue(value),
        bindings: {
          $imports: ["import { validateImportedValue } from './validators';"],
        },
      }),
    },
  ];
  return options;
};

/** Configure an import binding with a callable that references its local name. */
const createOptionsWithCustomImportBinding = (
  importStatement: string,
  callable: (value: unknown) => boolean,
): Parameters<typeof writeZodSchemas>[4] => {
  const options = createOutputOptions();
  options.override.zod.schemaExtension = [
    {
      type: 'string',
      format: '',
      validatorsGenerator: () => ({
        callable,
        bindings: { $imports: [importStatement] },
      }),
    },
  ];
  return options;
};

const createImportBindingsBuilder = (): Parameters<
  typeof writeZodSchemas
>[0] => {
  const schema = {
    type: 'object' as const,
    properties: {
      name: { type: 'string' as const },
      nickname: { type: 'string' as const },
    },
    required: ['name', 'nickname'],
  };
  return {
    spec: {
      openapi: '3.1.0',
      info: { title: 'test', version: '1.0.0' },
      components: { schemas: { UserSchema: schema } },
    },
    target: '',
    schemas: [{ name: 'UserSchema', schema }],
  };
};

const matchingValidatorImports = (content: string): string[] =>
  content.match(
    /import\s*\{\s*validateImportedValue\s*\}\s*from\s*['"]\.\/validators['"]/g,
  ) ?? [];

describe('write-zod-specs regressions', () => {
  it('does not rewrite unchanged direct zod output', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-mtime-'),
    );
    const schemasPath = path.join(root, 'schemas');
    const filePath = path.join(schemasPath, 'RangeSchema.ts');
    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
      },
      target: '',
      schemas: [
        {
          name: 'RangeSchema',
          schema: { type: 'number', minimum: 2, maximum: 10 },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    try {
      await writeZodSchemas(
        builder,
        schemasPath,
        '.ts',
        '',
        createOutputOptions(),
      );
      const past = new Date('2020-01-01T00:00:00.000Z');
      await fs.promises.utimes(filePath, past, past);

      await writeZodSchemas(
        builder,
        schemasPath,
        '.ts',
        '',
        createOutputOptions(),
      );

      expect((await fs.promises.stat(filePath)).mtimeMs).toBe(past.getTime());
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('writes const constraints before schema export', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
      },
      target: '',
      schemas: [
        {
          name: 'RangeSchema',
          schema: {
            type: 'number',
            minimum: 2,
            maximum: 10,
          },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    await writeZodSchemas(
      builder,
      schemasPath,
      '.ts',
      '',
      createOutputOptions(),
    );

    const filePath = path.join(schemasPath, 'RangeSchema.ts');
    const fileContent = await fs.promises.readFile(filePath, 'utf8');

    expect(fileContent).toContain('export const RangeSchemaMin = 2;');
    expect(fileContent).toContain('export const RangeSchemaMax = 10;');
    expect(
      fileContent.indexOf('export const RangeSchemaMin = 2;'),
    ).toBeLessThan(fileContent.indexOf('export const RangeSchema ='));
    expect(fileContent).toContain(
      'export const RangeSchema = zod.number().min(RangeSchemaMin).max(RangeSchemaMax)',
    );
    expect(fileContent).toContain(
      'export type RangeSchema = zod.input<typeof RangeSchema>;',
    );
    expect(fileContent).toContain(
      'export type RangeSchemaOutput = zod.output<typeof RangeSchema>;',
    );
    expect(fileContent).not.toContain('\n    export type RangeSchema =');
    expect(fileContent).not.toContain(
      'export const RangeSchema = export const',
    );

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('writes zod mini schema files with zod/mini imports', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-mini-'),
    );
    const schemasPath = path.join(root, 'schemas');
    const output = createOutputOptions();
    output.override.zod.variant = 'mini';
    output.override.zod.version = 4;

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
      },
      target: '',
      schemas: [
        {
          name: 'RangeSchema',
          schema: {
            type: 'number',
            minimum: 2,
            maximum: 10,
          },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    await writeZodSchemas(builder, schemasPath, '.ts', '', output);

    const fileContent = await fs.promises.readFile(
      path.join(schemasPath, 'RangeSchema.ts'),
      'utf8',
    );

    expect(fileContent).toContain("import * as zod from 'zod/mini';");
    expect(fileContent).toContain(
      'export const RangeSchema = /*#__PURE__*/ zod.number().check(/*#__PURE__*/ zod.gte(RangeSchemaMin)).check(/*#__PURE__*/ zod.lte(RangeSchemaMax))',
    );

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it("defaults 'auto' to zod v4 syntax when no packageJson is available", async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
      },
      target: '',
      schemas: [
        {
          name: 'PetSchema',
          schema: {
            type: 'object',
            properties: {
              email: {
                type: 'string',
                format: 'email',
              },
            },
          },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    await writeZodSchemas(
      builder,
      schemasPath,
      '.ts',
      '',
      createOutputOptions(),
    );

    const filePath = path.join(schemasPath, 'PetSchema.ts');
    const fileContent = await fs.promises.readFile(filePath, 'utf8');

    expect(fileContent).toContain('zod.strictObject({');
    expect(fileContent).toContain('"email": zod.email().optional()');
    expect(fileContent).not.toContain('.strict()');
    expect(fileContent).not.toContain('zod.string().email()');

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('merges case-colliding schema files and keeps canonical index export', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    const schemasPath = path.join(root, 'schemas');

    const context = {
      output: {
        override: {
          useDates: false,
          zod: {
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      },
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
      },
      target: '',
      workspace: root,
    } satisfies MinimalVerbsContext;

    const verbOptions = {
      firstVerb: {
        operationName: 'fooBar',
        typeName: 'fooBar',
        originalOperation: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'number',
                  minimum: 2,
                },
              },
            },
          },
          parameters: [],
        },
        response: {
          types: {
            success: [],
            errors: [],
          },
        },
      },
      secondVerb: {
        operationName: 'Foobar',
        typeName: 'Foobar',
        originalOperation: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'number',
                  minimum: 3,
                },
              },
            },
          },
          parameters: [],
        },
        response: {
          types: {
            success: [],
            errors: [],
          },
        },
      },
    } satisfies Parameters<typeof writeZodSchemasFromVerbs>[0];

    await writeZodSchemasFromVerbs(
      verbOptions,
      schemasPath,
      '.ts',
      '',
      createOutputOptions(),
      context,
    );

    const directoryFiles = await fs.promises.readdir(schemasPath);
    const schemaFiles = directoryFiles.filter((file) =>
      file.toLowerCase().startsWith('foobarbody.'),
    );

    expect(schemaFiles).toHaveLength(1);

    const mergedFilePath = path.join(schemasPath, schemaFiles[0]);
    const mergedContent = await fs.promises.readFile(mergedFilePath, 'utf8');

    expect(mergedContent).toContain('export const FooBarBodyMin = 2;');
    expect(mergedContent).toContain('export const FoobarBodyMin = 3;');
    expect(mergedContent).toContain(
      'export const FooBarBody = zod.number().min(FooBarBodyMin)',
    );
    expect(mergedContent).toContain(
      'export const FoobarBody = zod.number().min(FoobarBodyMin)',
    );

    const indexPath = path.join(schemasPath, 'index.ts');
    const indexContent = await fs.promises.readFile(indexPath, 'utf8');
    const mergedSchemaExport = path.basename(schemaFiles[0], '.ts');

    expect(indexContent).toContain(`export * from './${mergedSchemaExport}';`);

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('writes default const before schema export in split output (#2801)', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
      },
      target: '',
      schemas: [
        {
          name: 'DefaultedSchema',
          schema: {
            type: 'string',
            default: 'hello',
          },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    await writeZodSchemas(
      builder,
      schemasPath,
      '.ts',
      '',
      createOutputOptions(),
    );

    const filePath = path.join(schemasPath, 'DefaultedSchema.ts');
    const fileContent = await fs.promises.readFile(filePath, 'utf8');

    expect(fileContent).toContain(
      'export const DefaultedSchemaDefault = `hello`;',
    );
    expect(fileContent).toContain(
      'export const DefaultedSchema = zod.string()',
    );
    expect(
      fileContent.indexOf('export const DefaultedSchemaDefault = `hello`;'),
    ).toBeLessThan(fileContent.indexOf('export const DefaultedSchema ='));
    expect(fileContent).not.toContain(
      'export const DefaultedSchema = export const',
    );

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('honors response generate override in split zod output', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    const schemasPath = path.join(root, 'schemas');

    const context = {
      output: {
        override: {
          useDates: false,
          zod: {
            dateTimeOptions: {},
            timeOptions: {},
          },
        },
      },
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
      },
      target: '',
      workspace: root,
    } satisfies MinimalVerbsContext;

    const verbOptions = {
      getPet: {
        operationName: 'getPet',
        typeName: 'getPet',
        originalOperation: {
          parameters: [],
        },
        override: {
          ...createOutputOptions().override,
          zod: {
            ...createOutputOptions().override.zod,
            generate: {
              param: true,
              body: true,
              query: true,
              header: true,
              response: false,
            },
          },
        },
        response: {
          types: {
            success: [
              {
                value: 'GetPetResponse',
                originalSchema: {
                  type: 'object',
                  properties: {
                    id: {
                      type: 'string',
                    },
                  },
                },
              },
            ],
            errors: [],
          },
        },
      },
    } satisfies Parameters<typeof writeZodSchemasFromVerbs>[0];

    await writeZodSchemasFromVerbs(
      verbOptions,
      schemasPath,
      '.ts',
      '',
      createOutputOptions(),
      context,
    );

    if (fs.existsSync(schemasPath)) {
      const directoryFiles = await fs.promises.readdir(schemasPath);

      expect(directoryFiles).not.toContain('GetPetResponse.ts');
    }

    await fs.promises.rm(root, { recursive: true, force: true });
  });
});

describe('write-zod-specs schemaExtension forwarding', () => {
  it('applies configured extensions to both split and inline component schemas', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-extension-'),
    );
    try {
      const builder = {
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
        },
        target: '',
        schemas: [
          {
            name: 'UserSchema',
            schema: {
              type: 'object' as const,
              properties: {
                name: { type: 'string' as const },
                age: { type: 'number' as const },
              },
              required: ['name', 'age'],
            },
          },
        ],
      } satisfies Parameters<typeof writeZodSchemas>[0];
      const output = createOptionsWithSchemaExtension();
      const inline = generateZodSchemasInline(builder, output);
      expect(inline).toContain('extension-marker');
      expect(inline).toContain('const marker = "extension-marker";');
      expect(inline).toContain('.refine(');
      expect(inline).toContain('"age": zod.number()');

      const schemasPath = path.join(root, 'schemas');
      await writeZodSchemas(builder, schemasPath, '.ts', '', output);
      const content = await fs.promises.readFile(
        path.join(schemasPath, 'UserSchema.ts'),
        'utf8',
      );
      expect(content).toContain('extension-marker');
      expect(content).toContain('const marker = "extension-marker";');
      expect(content).toContain('.refine(');
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('applies configured extensions to reusable components in split and inline modes', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-extension-'),
    );
    try {
      const builder = {
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
          components: {
            schemas: {
              User: {
                type: 'object' as const,
                properties: { name: { type: 'string' as const } },
                required: ['name'],
              },
            },
          },
        },
        target: '',
        schemas: [
          { name: 'User', schema: { $ref: '#/components/schemas/User' } },
        ],
      } satisfies Parameters<typeof writeZodSchemas>[0];
      const output = createOptionsWithSchemaExtension();
      output.override.zod.generateReusableSchemas = true;

      const inline = generateZodSchemasInline(builder, output);
      expect(inline).toContain('extension-marker');
      expect(inline).toContain('const marker = "extension-marker";');
      expect(inline).toContain('.refine(');

      const schemasPath = path.join(root, 'schemas');
      await writeZodSchemas(builder, schemasPath, '.ts', '', output);
      const content = await fs.promises.readFile(
        path.join(schemasPath, 'User.ts'),
        'utf8',
      );
      expect(content).toContain('extension-marker');
      expect(content).toContain('const marker = "extension-marker";');
      expect(content).toContain('.refine(');
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  // Media type names are case-insensitive (RFC 9110 §8.3.1). Endpoints import
  // `${OperationName}Body` from the zod schemas path, so a body declared in
  // another case still needs that export (#3066, #4369).
  it('writes body schemas for media types declared in another case', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-media-type-case-'),
    );
    try {
      const context = {
        output: {
          override: {
            useDates: false,
            zod: { dateTimeOptions: {}, timeOptions: {} },
          },
        },
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
        },
        target: '',
        workspace: root,
      } satisfies MinimalVerbsContext;
      const bodyOperation = (operationName: string, contentType: string) => ({
        operationName,
        typeName: operationName,
        originalOperation: {
          parameters: [],
          requestBody: {
            content: {
              [contentType]: {
                schema: {
                  type: 'object' as const,
                  properties: { label: { type: 'string' as const } },
                },
              },
            },
          },
        },
        response: { types: { success: [], errors: [] } },
      });
      const verbOptions = {
        submitJson: bodyOperation('submitJson', 'APPLICATION/JSON'),
        upload: bodyOperation('upload', 'Multipart/Form-Data'),
        submitForm: bodyOperation(
          'submitForm',
          'Application/X-WWW-Form-Urlencoded',
        ),
        submitVendorJson: bodyOperation(
          'submitVendorJson',
          'application/vnd.api+json',
        ),
        patchMerge: bodyOperation(
          'patchMerge',
          'application/merge-patch+json; charset=utf-8',
        ),
        uploadBesideVendorJson: {
          ...bodyOperation('uploadBesideVendorJson', 'multipart/form-data'),
          originalOperation: {
            parameters: [],
            requestBody: {
              content: {
                'application/vnd.api+json': {},
                'multipart/form-data': {
                  schema: {
                    type: 'object' as const,
                    properties: { label: { type: 'string' as const } },
                  },
                },
              },
            },
          },
        },
        uploadWithFormData: {
          ...bodyOperation('uploadWithFormData', 'multipart/form-data'),
          originalOperation: {
            parameters: [],
            requestBody: {
              content: {
                'application/vnd.api+json': {
                  schema: {
                    type: 'object' as const,
                    properties: { other: { type: 'string' as const } },
                  },
                },
                'multipart/form-data': {
                  schema: {
                    type: 'object' as const,
                    properties: { label: { type: 'string' as const } },
                  },
                },
              },
            },
          },
          body: { contentType: 'multipart/form-data' },
          override: {
            splitByContentType: true,
            zod: { generate: createOutputOptions().override.zod.generate },
          },
        },
      } satisfies Parameters<typeof writeZodSchemasFromVerbs>[0];
      const schemasPath = path.join(root, 'schemas');
      await writeZodSchemasFromVerbs(
        verbOptions,
        schemasPath,
        '.ts',
        '',
        createOutputOptions(),
        context,
      );

      for (const name of [
        'SubmitJsonBody',
        'UploadBody',
        'SubmitFormBody',
        'SubmitVendorJsonBody',
        'PatchMergeBody',
        'UploadBesideVendorJsonBody',
        'UploadWithFormDataBody',
      ]) {
        const content = await fs.promises.readFile(
          path.join(schemasPath, `${name}.ts`),
          'utf8',
        );
        expect(content).toContain('label');
      }
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('forwards extensions to operation parameters, JSON bodies, responses and multipart bodies', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-verb-extension-'),
    );
    try {
      const context = {
        output: {
          override: {
            useDates: false,
            zod: { dateTimeOptions: {}, timeOptions: {} },
          },
        },
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
        },
        target: '',
        workspace: root,
      } satisfies MinimalVerbsContext;
      const verbOptions = {
        submit: {
          operationName: 'submit',
          typeName: 'submit',
          originalOperation: {
            parameters: [
              {
                name: 'filter',
                in: 'query' as const,
                required: true,
                schema: { type: 'string' as const },
              },
            ],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object' as const,
                    properties: { label: { type: 'string' as const } },
                  },
                },
              },
            },
          },
          response: {
            types: {
              success: [
                {
                  value: 'SubmitResponse',
                  originalSchema: { type: 'string' as const },
                },
              ],
              errors: [],
            },
          },
        },
        upload: {
          operationName: 'upload',
          typeName: 'upload',
          originalOperation: {
            parameters: [],
            requestBody: {
              content: {
                'multipart/form-data': {
                  schema: {
                    type: 'object' as const,
                    properties: { description: { type: 'string' as const } },
                  },
                },
              },
            },
          },
          response: { types: { success: [], errors: [] } },
        },
      } satisfies Parameters<typeof writeZodSchemasFromVerbs>[0];
      const schemasPath = path.join(root, 'schemas');
      await writeZodSchemasFromVerbs(
        verbOptions,
        schemasPath,
        '.ts',
        '',
        createOptionsWithSchemaExtension(),
        context,
      );

      for (const name of [
        'SubmitParams',
        'SubmitBody',
        'SubmitResponse',
        'UploadBody',
      ]) {
        const content = await fs.promises.readFile(
          path.join(schemasPath, `${name}.ts`),
          'utf8',
        );
        expect(content).toContain('extension-marker');
        expect(content).toContain('.refine(');
      }
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('uses an operation-specific schemaExtension instead of the global override', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-verb-override-extension-'),
    );
    try {
      const output = createOptionsWithSchemaExtension();
      const context = {
        output: {
          override: {
            zod: { dateTimeOptions: {}, timeOptions: {} },
          },
        },
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
        },
        target: '',
        workspace: root,
      } satisfies MinimalVerbsContext;
      const verbs = {
        submit: {
          operationName: 'submit',
          typeName: 'submit',
          originalOperation: {
            parameters: [],
            requestBody: {
              content: {
                'application/json': { schema: { type: 'string' as const } },
              },
            },
          },
          override: {
            zod: {
              generate: output.override.zod.generate,
              schemaExtension: [
                {
                  type: 'string' as const,
                  format: '',
                  validatorsGenerator: () => ({
                    callable: (value: unknown) =>
                      typeof value === 'string' &&
                      value.endsWith('local-extension'),
                    bindings: null,
                  }),
                },
              ],
            },
          },
          response: { types: { success: [], errors: [] } },
        },
      } satisfies Parameters<typeof writeZodSchemasFromVerbs>[0];
      const schemasPath = path.join(root, 'schemas');
      await writeZodSchemasFromVerbs(
        verbs,
        schemasPath,
        '.ts',
        '',
        output,
        context,
      );
      const content = await fs.promises.readFile(
        path.join(schemasPath, 'SubmitBody.ts'),
        'utf8',
      );
      expect(content).toContain('local-extension');
      expect(content).not.toContain('const marker =');
      expect(content).not.toContain('extension-marker');
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
});

describe('component schema constraint const names (#4343)', () => {
  // `NetIface.cfg.mtu` (inlined from the `NetIfaceCfg` ref) and
  // `NetIfaceCfg.mtu` both derive the const prefix `NetIfaceCfgMtu`.
  const createBuilder = () =>
    ({
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            NetIface: {
              type: 'object',
              properties: {
                cfg: {
                  $ref: '#/components/schemas/NetIfaceCfg',
                  description: 'The configuration settings',
                },
              },
              required: ['cfg'],
            },
            NetIfaceCfg: {
              type: 'object',
              properties: {
                mtu: { type: 'integer', minimum: 68, maximum: 65_535 },
              },
              required: ['mtu'],
            },
            Net: {
              type: 'object',
              properties: {
                ifaceCfgMtu: { type: 'integer', minimum: 2 },
              },
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'NetIface', schema: { $ref: '#/components/schemas/NetIface' } },
        {
          name: 'NetIfaceCfg',
          schema: { $ref: '#/components/schemas/NetIfaceCfg' },
        },
        { name: 'Net', schema: { $ref: '#/components/schemas/Net' } },
      ],
    }) satisfies Parameters<typeof writeZodSchemas>[0];

  const getExportedConstNames = (content: string) =>
    [...content.matchAll(/^export const (\w+) = (?!zod)/gm)].map(
      ([, constName]) => constName,
    );

  it('keeps const names unique across files sharing a barrel', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    const schemasPath = path.join(root, 'schemas');

    try {
      await writeZodSchemas(
        createBuilder(),
        schemasPath,
        '.ts',
        '',
        createOutputOptions(),
      );

      const files = await fs.promises.readdir(schemasPath);
      const contents = await Promise.all(
        files
          .filter((file) => file !== 'index.ts')
          .map((file) =>
            fs.promises.readFile(path.join(schemasPath, file), 'utf8'),
          ),
      );
      const constNames = contents.flatMap(getExportedConstNames);

      expect(constNames.length).toBeGreaterThan(0);
      expect(new Set(constNames).size).toBe(constNames.length);
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('keeps const names unique within a single inline file', () => {
    const result = generateZodSchemasInline(
      createBuilder(),
      createOutputOptions(),
    );
    const constNames = getExportedConstNames(result);

    expect(constNames.length).toBeGreaterThan(0);
    expect(new Set(constNames).size).toBe(constNames.length);
  });

  it('keeps const names unique with generateReusableSchemas', () => {
    const output = createOutputOptions();
    (output.override.zod as Record<string, unknown>).generateReusableSchemas =
      true;

    const result = generateZodSchemasInline(createBuilder(), output);
    const constNames = getExportedConstNames(result);

    expect(constNames.length).toBeGreaterThan(0);
    expect(new Set(constNames).size).toBe(constNames.length);
  });

  it('keeps const names unique across operation and component schemas in single-file mode', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    const schemasPath = path.join(root, 'schemas.ts');
    // Operation response `GetPet200.mtu` and component `Get.pet200Mtu` both
    // derive the const prefix `getPet200Mtu`.
    const spec = {
      openapi: '3.1.0',
      info: { title: 'test', version: '1.0.0' },
      components: {
        schemas: {
          Get: {
            type: 'object',
            properties: { pet200Mtu: { type: 'integer', minimum: 68 } },
          },
        },
      },
    };
    const verbOptions = {
      getPet: {
        operationName: 'getPet',
        typeName: 'getPet',
        originalOperation: { parameters: [] },
        response: {
          types: {
            success: [
              {
                value: 'GetPet200',
                originalSchema: {
                  type: 'object',
                  properties: { mtu: { type: 'integer', minimum: 68 } },
                },
              },
            ],
            errors: [],
          },
        },
      },
    } as never;
    const context = {
      output: {
        override: {
          useDates: false,
          zod: { dateTimeOptions: {}, timeOptions: {} },
        },
      },
      spec: spec as never,
      target: '',
      workspace: root,
    } satisfies MinimalVerbsContext;

    try {
      await writeZodSchemasSingle(
        {
          spec: spec as never,
          target: '',
          schemas: [
            { name: 'Get', schema: { $ref: '#/components/schemas/Get' } },
          ],
        },
        verbOptions,
        schemasPath,
        '.ts',
        '',
        createOutputOptions(),
        context,
      );

      const constNames = getExportedConstNames(
        await fs.promises.readFile(schemasPath, 'utf8'),
      );

      expect(constNames).toHaveLength(2);
      expect(new Set(constNames).size).toBe(constNames.length);
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
});

describe('writeZodSchemas with generateReusableSchemas', () => {
  it('emits cross-file imports instead of inlining $refs', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: { owner: { $ref: '#/components/schemas/Owner' } },
              required: ['owner'],
            },
            Owner: {
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Pet', schema: { $ref: '#/components/schemas/Pet' } },
        { name: 'Owner', schema: { $ref: '#/components/schemas/Owner' } },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    const options = createOutputOptions();
    options.override.zod.generateReusableSchemas = true;

    await writeZodSchemas(builder, schemasPath, '.ts', '', options);

    const petContent = await fs.promises.readFile(
      path.join(schemasPath, 'Pet.ts'),
      'utf8',
    );
    const ownerContent = await fs.promises.readFile(
      path.join(schemasPath, 'Owner.ts'),
      'utf8',
    );

    expect(petContent).toMatch(/from '\.\/Owner'/);
    expect(petContent).not.toContain('__REF_');
    expect(ownerContent).not.toContain('__REF_');

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('emits schemas whose raw name differs from the sanitized model name', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-raw-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Page_Item_: {
              type: 'object',
              properties: { total: { type: 'number' } },
              required: ['total'],
            },
          },
        },
      },
      target: '',
      schemas: [
        {
          name: 'PageItem',
          schema: { $ref: '#/components/schemas/Page_Item_' },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    const options = createOutputOptions();
    options.override.zod.generateReusableSchemas = true;

    await writeZodSchemas(builder, schemasPath, '.ts', '', options);

    const fileExists = fs.existsSync(path.join(schemasPath, 'PageItem.ts'));
    expect(fileExists).toBe(true);

    const content = await fs.promises.readFile(
      path.join(schemasPath, 'PageItem.ts'),
      'utf8',
    );
    expect(content).toContain('export const PageItem = ');

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('exports equivalent aliases from the canonical routed file', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-alias-'),
    );
    try {
      const userSchema = {
        type: 'object' as const,
        properties: { id: { type: 'string' as const } },
        required: ['id'],
      };
      const wrapperSchema = {
        type: 'object' as const,
        properties: { user: { $ref: '#/components/schemas/UserDto' } },
        required: ['user'],
      };
      const builder = {
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
          components: {
            schemas: {
              UserDTO: userSchema,
              UserDto: userSchema,
              Wrapper: wrapperSchema,
            },
          },
        },
        target: '',
        schemas: [
          { name: 'UserDTO', schema: userSchema },
          { name: 'UserDto', schema: userSchema },
          { name: 'Wrapper', schema: wrapperSchema },
        ],
      } satisfies Parameters<typeof writeZodSchemas>[0];
      const plan = createSchemaOutputPlan({
        basePath: root,
        schemas: [
          {
            name: 'UserDTO',
            kind: 'schema',
            model: 'export type UserDTO = { id: string };',
            imports: [],
            schema: userSchema,
          },
          {
            name: 'UserDto',
            kind: 'schema',
            model: 'export type UserDto = { id: string };',
            imports: [],
            schema: userSchema,
          },
          {
            name: 'Wrapper',
            kind: 'schema',
            model: 'export type Wrapper = { user: UserDto };',
            imports: [{ name: 'UserDto' }],
            schema: wrapperSchema,
          },
        ],
        routes: { default: 'models' },
        namingConvention: NamingConvention.KEBAB_CASE,
        fileExtension: '.ts',
        indexFiles: true,
      });
      const options = createOutputOptions();
      options.namingConvention = NamingConvention.KEBAB_CASE;
      options.override.zod.generateReusableSchemas = true;

      const written = await writeZodSchemas(
        builder,
        root,
        '.ts',
        '',
        options,
        undefined,
        undefined,
        plan,
      );
      await writeZodSchemaRoutesBarrel(
        plan,
        '.ts',
        '',
        [...written.values()].flat(),
        NamingConvention.KEBAB_CASE,
      );

      const canonical = await fs.promises.readFile(
        path.join(root, 'models', 'user-dto.ts'),
        'utf8',
      );
      const wrapper = await fs.promises.readFile(
        path.join(root, 'models', 'wrapper.ts'),
        'utf8',
      );
      const barrel = await fs.promises.readFile(
        path.join(root, 'models', 'index.ts'),
        'utf8',
      );
      expect(canonical).toContain('export const UserDto = UserDTO;');
      expect(canonical).toContain('export type UserDto = UserDTO;');
      expect(fs.existsSync(path.join(root, 'models', 'user-dto-2.ts'))).toBe(
        false,
      );
      expect(wrapper).toMatch(/import \{ UserDto \} from '\.\/user-dto';/);
      expect(barrel).toContain("export * from './user-dto';");
      expect(barrel).not.toContain('user-dto-2');
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('keeps equivalent alias self references lazy in reusable schemas', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-alias-recursive-'),
    );
    try {
      const userSchema = {
        type: 'object' as const,
        properties: {
          id: { type: 'string' as const },
          child: { $ref: '#/components/schemas/UserDto' },
        },
        required: ['id'],
      };
      const wrapperSchema = {
        type: 'object' as const,
        properties: { user: { $ref: '#/components/schemas/UserDto' } },
        required: ['user'],
      };
      const schemas = {
        UserDTO: userSchema,
        UserDto: userSchema,
        Wrapper: wrapperSchema,
      };
      const builder = {
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
          components: { schemas },
        },
        target: '',
        schemas: Object.entries(schemas).map(([name, schema]) => ({
          name,
          schema,
        })),
      } satisfies Parameters<typeof writeZodSchemas>[0];
      const plan = createSchemaOutputPlan({
        basePath: root,
        schemas: Object.entries(schemas).map(([name, schema]) => ({
          name,
          kind: 'schema' as const,
          model: `export type ${name} = unknown;`,
          imports: [],
          schema,
        })),
        routes: { default: 'models' },
        namingConvention: NamingConvention.KEBAB_CASE,
        fileExtension: '.ts',
        indexFiles: true,
      });
      const options = createOutputOptions();
      options.namingConvention = NamingConvention.KEBAB_CASE;
      options.override.zod.generateReusableSchemas = true;

      await writeZodSchemas(
        builder,
        root,
        '.ts',
        '',
        options,
        undefined,
        undefined,
        plan,
      );

      const canonical = await fs.promises.readFile(
        path.join(root, 'models', 'user-dto.ts'),
        'utf8',
      );
      const wrapper = await fs.promises.readFile(
        path.join(root, 'models', 'wrapper.ts'),
        'utf8',
      );
      expect(canonical).toContain('zod.lazy(() => UserDTO)');
      expect(canonical).not.toMatch(/import \{ UserDto \}/);
      expect(canonical).toContain('export const UserDto = UserDTO;');
      expect(wrapper).toMatch(/import \{ UserDto \} from '\.\/user-dto';/);
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('rejects refinement imports shadowing equivalent alias exports', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-alias-refinement-collision-'),
    );
    try {
      const userSchema = {
        type: 'object' as const,
        properties: { id: { type: 'string' as const } },
        required: ['id'],
      };
      const schemas = { UserDTO: userSchema, UserDto: userSchema };
      const builder = {
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
          components: { schemas },
        },
        target: '',
        schemas: Object.entries(schemas).map(([name, schema]) => ({
          name,
          schema,
        })),
      } satisfies Parameters<typeof writeZodSchemas>[0];
      const plan = createSchemaOutputPlan({
        basePath: root,
        schemas: Object.entries(schemas).map(([name, schema]) => ({
          name,
          kind: 'schema' as const,
          model: `export type ${name} = { id: string };`,
          imports: [],
          schema,
        })),
        routes: { default: 'models' },
        namingConvention: NamingConvention.KEBAB_CASE,
        fileExtension: '.ts',
        indexFiles: true,
      });
      const UserDto = validateImportedValue;
      const options = createOptionsWithCustomImportBinding(
        "import { UserDto } from './validators';",
        (value) => UserDto(value),
      );
      options.namingConvention = NamingConvention.KEBAB_CASE;
      options.override.zod.generateReusableSchemas = true;

      await expect(
        writeZodSchemas(
          builder,
          root,
          '.ts',
          '',
          options,
          undefined,
          undefined,
          plan,
        ),
      ).rejects.toThrow(
        /Refinement import "UserDto".*local name "UserDto".*alias to "UserDtoRefinement"/,
      );
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('exports equivalent aliases from the canonical routed file without reusable schemas', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-alias-'),
    );
    try {
      const userSchema = {
        type: 'object' as const,
        properties: { id: { type: 'string' as const } },
        required: ['id'],
      };
      const wrapperSchema = {
        type: 'object' as const,
        properties: { user: { $ref: '#/components/schemas/UserDto' } },
        required: ['user'],
      };
      const builder = {
        spec: {
          openapi: '3.1.0',
          info: { title: 'test', version: '1.0.0' },
          components: {
            schemas: {
              UserDTO: userSchema,
              UserDto: userSchema,
              Wrapper: wrapperSchema,
            },
          },
        },
        target: '',
        schemas: [
          { name: 'UserDTO', schema: userSchema },
          { name: 'UserDto', schema: userSchema },
          { name: 'Wrapper', schema: wrapperSchema },
        ],
      } satisfies Parameters<typeof writeZodSchemas>[0];
      const plan = createSchemaOutputPlan({
        basePath: root,
        schemas: [
          {
            name: 'UserDTO',
            kind: 'schema',
            model: 'export type UserDTO = { id: string };',
            imports: [],
            schema: userSchema,
          },
          {
            name: 'UserDto',
            kind: 'schema',
            model: 'export type UserDto = { id: string };',
            imports: [],
            schema: userSchema,
          },
          {
            name: 'Wrapper',
            kind: 'schema',
            model: 'export type Wrapper = { user: UserDto };',
            imports: [{ name: 'UserDto' }],
            schema: wrapperSchema,
          },
        ],
        routes: { default: 'models' },
        namingConvention: NamingConvention.KEBAB_CASE,
        fileExtension: '.ts',
        indexFiles: true,
      });
      const options = createOutputOptions();
      options.namingConvention = NamingConvention.KEBAB_CASE;
      options.override.zod.generateReusableSchemas = false;

      const written = await writeZodSchemas(
        builder,
        root,
        '.ts',
        '',
        options,
        undefined,
        undefined,
        plan,
      );
      await writeZodSchemaRoutesBarrel(
        plan,
        '.ts',
        '',
        [...written.values()].flat(),
        NamingConvention.KEBAB_CASE,
      );

      const canonical = await fs.promises.readFile(
        path.join(root, 'models', 'user-dto.ts'),
        'utf8',
      );
      const wrapper = await fs.promises.readFile(
        path.join(root, 'models', 'wrapper.ts'),
        'utf8',
      );
      const barrel = await fs.promises.readFile(
        path.join(root, 'models', 'index.ts'),
        'utf8',
      );
      expect(canonical).toContain('export const UserDto = UserDTO;');
      expect(canonical).toContain('export type UserDto = UserDTO;');
      expect(fs.existsSync(path.join(root, 'models', 'user-dto-2.ts'))).toBe(
        false,
      );
      expect(wrapper).toContain('export const Wrapper =');
      expect(barrel).toContain("export * from './user-dto';");
      expect(barrel).not.toContain('user-dto-2');
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('pins recursive schemas to a generated TS type across files', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-rec-'),
    );
    const schemasPath = path.join(root, 'schemas');

    // Node <-> Edge mutual recursion: the back-edge is emitted as a `zod.lazy`,
    // so each `const` reads (transitively) its own binding and needs an
    // explicit `zod.ZodType<...>` annotation to satisfy TS7022.
    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Node: {
              type: 'object',
              properties: {
                edges: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/Edge' },
                },
              },
              required: ['edges'],
            },
            Edge: {
              type: 'object',
              properties: { to: { $ref: '#/components/schemas/Node' } },
              required: ['to'],
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Node', schema: { $ref: '#/components/schemas/Node' } },
        { name: 'Edge', schema: { $ref: '#/components/schemas/Edge' } },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    const options = createOutputOptions();
    options.override.zod.generateReusableSchemas = true;

    await writeZodSchemas(builder, schemasPath, '.ts', '', options);

    const nodeContent = await fs.promises.readFile(
      path.join(schemasPath, 'Node.ts'),
      'utf8',
    );

    // The recursive TS type is generated and the const is pinned to it.
    expect(nodeContent).toContain('export type Node = ');
    expect(nodeContent).toContain(
      'export const Node: zod.ZodType<Node, Node> = ',
    );
    // Cross-file reference to Edge is imported (so the generated type resolves).
    expect(nodeContent).toMatch(/from '\.\/Edge'/);
    // The acyclic `zod.input<typeof Node>` alias would be circular here.
    expect(nodeContent).not.toContain('export type Node = zod.input<');
    expect(nodeContent).not.toContain('__REF_');

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('imports type-only refs that the recursive TS body uses but the zod runtime drops', async () => {
    // A recursive schema whose TS type references a sibling component only
    // through `propertyNames` (record-key constraint). The zod runtime
    // collapses record keys to `zod.string()`, so that sibling never appears
    // in the entry's `usedRefs`. Pre-fix the split-mode writer derived imports
    // purely from `usedRefs`, leaving the rendered `Partial<Record<KeyType,
    // ...>>` referencing an unimported `KeyType` (TS2304).
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-pn-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            // `Tree` recurses through its `children` map. The map keys are
            // constrained by `RelationType` (propertyNames $ref); the values
            // are arrays of self-references.
            Tree: {
              type: 'object',
              properties: {
                children: {
                  type: 'object',
                  propertyNames: {
                    $ref: '#/components/schemas/RelationType',
                  },
                  additionalProperties: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/Tree' },
                  },
                },
              },
            },
            RelationType: {
              type: 'string',
              enum: ['parent', 'child', 'sibling'],
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Tree', schema: { $ref: '#/components/schemas/Tree' } },
        {
          name: 'RelationType',
          schema: { $ref: '#/components/schemas/RelationType' },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    const options = createOutputOptions();
    options.override.zod.generateReusableSchemas = true;

    await writeZodSchemas(builder, schemasPath, '.ts', '', options);

    const treeContent = await fs.promises.readFile(
      path.join(schemasPath, 'Tree.ts'),
      'utf8',
    );

    // The recursive TS type references RelationType through the record key.
    expect(treeContent).toMatch(/Record<\s*RelationType/);
    // And that sibling is imported so the file compiles.
    expect(treeContent).toMatch(
      /import \{ RelationType \} from '\.\/RelationType'/,
    );
    // `resolveValue` reports `Tree` itself in its imports for the recursive
    // body; the writer must filter self-refs so `Tree.ts` doesn't import from
    // `./Tree`.
    expect(treeContent).not.toMatch(/from '\.\/Tree'/);
    expect(treeContent).not.toContain('__REF_');

    // The bug's mechanism: the zod runtime collapses `propertyNames` to a
    // plain string key (`zod.record(zod.string(), ...)`), so `RelationType`
    // never enters `usedRefs` from the runtime path. Pin that here — if the
    // runtime ever started carrying the propertyNames ref through to the zod
    // expression, `RelationType` would land in `usedRefs` directly and the
    // `extraImports` path would no longer be load-bearing for this case.
    expect(treeContent).toMatch(/zod\.record\(\s*zod\.string\(\)/);
    expect(treeContent).not.toMatch(/zod\.record\(\s*RelationType/);

    // RelationType itself is emitted as a sibling file; the import above
    // would dangle without this. Asserting the emission keeps "what's
    // imported" and "what's written" in lockstep.
    expect(fs.existsSync(path.join(schemasPath, 'RelationType.ts'))).toBe(true);

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('references a direct self-$ref by its own name in the recursive TS type (#4278)', async () => {
    // A property that `$ref`s straight back to its parent makes `resolveValue`
    // alias the self-import to `__Node`. The writer drops self-imports, so the
    // alias must not leak into the TS body or `__Node` is undeclared (TS2304).
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-self-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Node: {
              type: 'object',
              properties: {
                child: { $ref: '#/components/schemas/Node' },
                text: { type: 'string' },
              },
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Node', schema: { $ref: '#/components/schemas/Node' } },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    // The self-import alias only kicks in when `output.schemas` is set, which
    // is always the case on the real `schemas: { type: 'zod' }` path.
    const options = {
      ...createOutputOptions(),
      schemas: { path: schemasPath, type: 'zod' },
    } as Parameters<typeof writeZodSchemas>[4];
    options.override.zod.generateReusableSchemas = true;

    await writeZodSchemas(builder, schemasPath, '.ts', '', options);

    const nodeContent = await fs.promises.readFile(
      path.join(schemasPath, 'Node.ts'),
      'utf8',
    );

    expect(nodeContent).toMatch(/child\?: Node;/);
    expect(nodeContent).not.toContain('__Node');
    expect(nodeContent).not.toContain('__REF_');
    expect(nodeContent).toContain('zod.lazy(() => Node)');
    expect(nodeContent).not.toMatch(/from '\.\/Node'/);

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('keeps int64 as number in the recursive TS type when useBigInt is on (#4390)', async () => {
    // The zod generator maps every integer to `zod.int()`, so the pinned TS
    // type must say `number` too or `zod.ZodType<Node>` fails to typecheck.
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-bigint-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Node: {
              type: 'object',
              properties: {
                id: { type: 'integer', format: 'int64' },
                child: { $ref: '#/components/schemas/Node' },
              },
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Node', schema: { $ref: '#/components/schemas/Node' } },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    const options = {
      ...createOutputOptions(),
      schemas: { path: schemasPath, type: 'zod' },
    } as Parameters<typeof writeZodSchemas>[4];
    options.override.zod.generateReusableSchemas = true;
    Object.assign(options.override, { useBigInt: true });

    try {
      await writeZodSchemas(builder, schemasPath, '.ts', '', options);

      const nodeContent = await fs.promises.readFile(
        path.join(schemasPath, 'Node.ts'),
        'utf8',
      );

      expect(nodeContent).toContain(
        'export const Node: zod.ZodType<Node, Node> = ',
      );
      expect(nodeContent).toMatch(/id\?: number;/);
      expect(nodeContent).not.toContain('bigint');
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('emits the implicit sub-model an inline nested object hoists in a recursive schema', async () => {
    // A recursive schema (self-loop via `next`) takes the explicit
    // `zod.ZodType<T>` path, whose TS body is hand-written from
    // `resolveValue().value`. That body references the implicit sub-model
    // `resolveValue` mints for the inline `meta` object (`ActionMeta`), which
    // arrives in `resolved.schemas`. Pre-fix the writer dropped
    // `resolved.schemas`, so the body named a type that was never declared
    // (TS2552 in single-file output, TS2305 in split). The acyclic path never
    // hits this: it derives its type via `zod.input<typeof X>`.
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reuse-sub-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Action: {
              type: 'object',
              properties: {
                next: { $ref: '#/components/schemas/Action' },
                meta: {
                  type: 'object',
                  properties: { label: { type: 'string' } },
                },
              },
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Action', schema: { $ref: '#/components/schemas/Action' } },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    const options = createOutputOptions();
    options.override.zod.generateReusableSchemas = true;

    await writeZodSchemas(builder, schemasPath, '.ts', '', options);

    const actionContent = await fs.promises.readFile(
      path.join(schemasPath, 'Action.ts'),
      'utf8',
    );

    // The recursive path is taken (so the hand-written body is in play) and
    // references the hoisted sub-model.
    expect(actionContent).toContain(
      'export const Action: zod.ZodType<Action, Action> = ',
    );
    expect(actionContent).toMatch(/meta\??: ActionMeta/);
    // The sub-model is declared locally in the same file — not a dangling
    // reference, not a cross-file import, and no sibling file is written for
    // it (it isn't a component).
    expect(actionContent).toContain('export type ActionMeta = ');
    expect(actionContent).not.toMatch(/from '\.\/ActionMeta'/);
    expect(fs.existsSync(path.join(schemasPath, 'ActionMeta.ts'))).toBe(false);
    expect(actionContent).not.toContain('__REF_');

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  it('pins Zod 4 recursive schemas to ZodType<T, T> when input equals output (#5045)', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-5045-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Node: {
              type: 'object',
              required: ['name'],
              properties: {
                name: { type: 'string' },
                children: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/Node' },
                },
              },
            },
            DefaultNode: {
              type: 'object',
              required: ['name'],
              properties: {
                name: { type: 'string', default: 'root' },
                child: { $ref: '#/components/schemas/DefaultNode' },
              },
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Node', schema: { $ref: '#/components/schemas/Node' } },
        {
          name: 'DefaultNode',
          schema: { $ref: '#/components/schemas/DefaultNode' },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    const options = createOutputOptions();
    options.override.zod.generateReusableSchemas = true;
    options.override.zod.version = 4;

    try {
      await writeZodSchemas(builder, schemasPath, '.ts', '', options);
      const nodeContent = await fs.promises.readFile(
        path.join(schemasPath, 'Node.ts'),
        'utf8',
      );
      const defaultNodeContent = await fs.promises.readFile(
        path.join(schemasPath, 'DefaultNode.ts'),
        'utf8',
      );

      expect(nodeContent).toContain(
        'export const Node: zod.ZodType<Node, Node> = ',
      );
      expect(defaultNodeContent).toContain(
        'export const DefaultNode: zod.ZodType<DefaultNode> = ',
      );

      // Zod 3 defaults Input = Output; its second type parameter is Def.
      const v3Dir = path.join(root, 'schemas-v3');
      const v3Options = createOutputOptions();
      v3Options.override.zod.generateReusableSchemas = true;
      v3Options.override.zod.version = 3;
      await writeZodSchemas(builder, v3Dir, '.ts', '', v3Options);
      const v3NodeContent = await fs.promises.readFile(
        path.join(v3Dir, 'Node.ts'),
        'utf8',
      );
      expect(v3NodeContent).toContain(
        'export const Node: zod.ZodType<Node> = ',
      );
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
});

describe('buildSiblingImports', () => {
  // The helper is exported for these tests because no `resolveValue` caller
  // that feeds `renderReusableSchemaEntry` produces aliased imports today —
  // an integration test can't reach the alias branch through a real spec.
  // Driving the helper directly pins the contract.
  const componentNames = new Set(['Foo', 'Bar', 'Baz']);

  it('emits one bare import per name from usedRefs', () => {
    const out = buildSiblingImports({
      usedRefs: ['Foo', 'Bar'],
      extraImports: [],
      entryName: 'Entry',
      componentNames,
      namingConvention: 'PascalCase',
      importExt: '',
    });

    expect(out).toBe(
      `import { Bar } from './Bar';\nimport { Foo } from './Foo';`,
    );
  });

  it('emits an aliased import when extraImports carries `alias`', () => {
    const out = buildSiblingImports({
      usedRefs: [],
      extraImports: [{ name: 'Foo', alias: 'FooBis' }],
      entryName: 'Entry',
      componentNames,
      namingConvention: 'PascalCase',
      importExt: '',
    });

    // Filename derives from the export `name`; the alias only changes the
    // local binding.
    expect(out).toBe(`import { Foo as FooBis } from './Foo';`);
  });

  it('lets an aliased extraImports entry override a bare usedRefs entry for the same name', () => {
    const out = buildSiblingImports({
      usedRefs: ['Foo'],
      extraImports: [{ name: 'Foo', alias: 'FooBis' }],
      entryName: 'Entry',
      componentNames,
      namingConvention: 'PascalCase',
      importExt: '',
    });

    // The recursive TS body uses the local binding (`FooBis`); the aliased
    // form has to win, otherwise the body refers to an unbound name.
    expect(out).toBe(`import { Foo as FooBis } from './Foo';`);
  });

  it('drops self-refs and non-component names', () => {
    const out = buildSiblingImports({
      usedRefs: ['Entry', 'Foo'],
      extraImports: [
        { name: 'Entry', alias: 'EntryBis' },
        { name: 'NotAComponent' },
        { name: 'Bar' },
      ],
      entryName: 'Entry',
      componentNames,
      namingConvention: 'PascalCase',
      importExt: '',
    });

    expect(out).toBe(
      `import { Bar } from './Bar';\nimport { Foo } from './Foo';`,
    );
  });

  it('sorts by source name (stable across `extraImports` and `usedRefs` order)', () => {
    const out = buildSiblingImports({
      usedRefs: ['Foo'],
      extraImports: [{ name: 'Baz' }, { name: 'Bar', alias: 'BarBis' }],
      entryName: 'Entry',
      componentNames,
      namingConvention: 'PascalCase',
      importExt: '',
    });

    expect(out).toBe(
      `import { Bar as BarBis } from './Bar';\n` +
        `import { Baz } from './Baz';\n` +
        `import { Foo } from './Foo';`,
    );
  });
});

describe('writeZodSchemasFromVerbs with generateReusableSchemas', () => {
  it('skips operation wrapper when body is a pure $ref', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-verbs-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const verbOptions = {
      petCreate: {
        operationName: 'petCreate',
        typeName: 'petCreate',
        originalOperation: {
          requestBody: {
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Pet' },
              },
            },
          },
        },
        response: { types: { success: [], errors: [] } },
      },
    } as never;

    const options = createOutputOptions();
    options.override.zod.generateReusableSchemas = true;
    const ctx = {
      output: {
        override: {
          useDates: false,
          zod: { dateTimeOptions: {}, timeOptions: {} },
        },
      },
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Pet: { type: 'object', properties: { id: { type: 'number' } } },
          },
        },
      } as never,
      target: '',
      workspace: '',
    } satisfies MinimalVerbsContext;

    await writeZodSchemasFromVerbs(
      verbOptions,
      schemasPath,
      '.ts',
      '',
      options,
      ctx,
    );

    // No PetCreateBody file should be emitted because the body is a pure ref.
    const fileExists = fs.existsSync(
      path.join(schemasPath, 'PetCreateBody.ts'),
    );
    expect(fileExists).toBe(false);

    await fs.promises.rm(root, { recursive: true, force: true });
  });

  // Regression for #3463: an operation param/body/response that references a
  // component schema (e.g. a nullable enum query param) must rewrite the
  // `__REF_<name>__` sentinel to the bare identifier AND emit the import.
  it('rewrites sentinels and emits imports for refs in operation schemas', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-verbs-ref-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const verbOptions = {
      findPetsByStatus: {
        operationName: 'findPetsByStatus',
        typeName: 'findPetsByStatus',
        originalOperation: {
          parameters: [
            {
              name: 'status',
              in: 'query',
              required: false,
              schema: {
                anyOf: [
                  { $ref: '#/components/schemas/PetStatus' },
                  { type: 'null' },
                ],
              },
            },
          ],
        },
        response: { types: { success: [], errors: [] } },
      },
    } as never;

    const options = createOutputOptions();
    // camelCase namingConvention → file names are camelCased (`petStatus.ts`),
    // but the exported identifier is always PascalCase (`PetStatus`).
    (options as { namingConvention: string }).namingConvention = 'camelCase';
    options.override.zod.generateReusableSchemas = true;
    const ctx = {
      output: {
        override: {
          useDates: false,
          zod: { dateTimeOptions: {}, timeOptions: {} },
        },
      },
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            PetStatus: {
              type: 'string',
              enum: ['available', 'pending', 'sold'],
            },
          },
        },
      } as never,
      target: '',
      workspace: '',
    } satisfies MinimalVerbsContext;

    await writeZodSchemasFromVerbs(
      verbOptions,
      schemasPath,
      '.ts',
      '',
      options,
      ctx,
    );

    const content = await fs.promises.readFile(
      path.join(schemasPath, 'findPetsByStatusParams.ts'),
      'utf8',
    );

    // Sentinel resolved to the bare PascalCase identifier...
    expect(content).not.toContain('__REF_');
    expect(content).toContain('zod.union([PetStatus,');
    // ...and the matching import is emitted (PascalCase symbol, camelCase file).
    expect(content).toContain("import { PetStatus } from './petStatus';");

    await fs.promises.rm(root, { recursive: true, force: true });
  });
});

describe('writeZodSchemasFromVerbs $ref parameter resolution', () => {
  it('includes $ref parameters in generated query param schemas', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-ref-param-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const verbOptions = {
      listPets: {
        operationName: 'listPets',
        typeName: 'listPets',
        originalOperation: {
          parameters: [
            { $ref: '#/components/parameters/pageQuery' },
            {
              name: 'status',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
          ],
        },
        response: { types: { success: [], errors: [] } },
      },
    } as never;

    const ctx = {
      output: {
        override: {
          useDates: false,
          zod: { dateTimeOptions: {}, timeOptions: {} },
        },
      },
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          parameters: {
            pageQuery: {
              name: 'page',
              in: 'query',
              required: false,
              schema: { type: 'number', minimum: 1, default: 1 },
            },
          },
        },
      } as never,
      target: '',
      workspace: '',
    } satisfies MinimalVerbsContext;

    await writeZodSchemasFromVerbs(
      verbOptions,
      schemasPath,
      '.ts',
      '',
      createOutputOptions(),
      ctx,
    );

    const content = await fs.promises.readFile(
      path.join(schemasPath, 'ListPetsParams.ts'),
      'utf8',
    );

    expect(content).toContain('"page"');
    expect(content).toContain('"status"');

    await fs.promises.rm(root, { recursive: true, force: true });
  });
});

describe('generateZodSchemasInline with generateReusableSchemas', () => {
  it('emits one named schema per reachable component ref', () => {
    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Pet: {
              type: 'object',
              properties: { owner: { $ref: '#/components/schemas/Owner' } },
              required: ['owner'],
            },
            Owner: {
              type: 'object',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Pet', schema: { $ref: '#/components/schemas/Pet' } },
        { name: 'Owner', schema: { $ref: '#/components/schemas/Owner' } },
      ],
    } satisfies Parameters<typeof generateZodSchemasInline>[0];

    const output = createOutputOptions();
    (output.override.zod as Record<string, unknown>).generateReusableSchemas =
      true;

    const result = generateZodSchemasInline(builder, output);

    expect(result).toContain('export const Owner =');
    expect(result).toContain('export const Pet =');
    // Pet references Owner by name (direct, since DAG).
    // Property name may be quoted in the output ("owner" or owner).
    expect(result).toMatch(/"?owner"?:\s*Owner/);
    // No sentinels.
    expect(result).not.toContain('__REF_');
  });

  it('emits schemas whose raw name differs from the sanitized model name', () => {
    // `__my_data` sanitizes to `_MyData`. The inline writer must seed from the
    // RAW component keys; seeding from `builder.schemas` (sanitized) yields a
    // ref (`#/components/schemas/_MyData`) absent from `components.schemas`, so
    // the definition used to be dropped — leaving the operation wrapper that
    // references it dangling.
    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            __my_data: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: '_MyData', schema: { $ref: '#/components/schemas/__my_data' } },
      ],
    } satisfies Parameters<typeof generateZodSchemasInline>[0];

    const output = createOutputOptions();
    (output.override.zod as Record<string, unknown>).generateReusableSchemas =
      true;

    const result = generateZodSchemasInline(builder, output);

    expect(result).toContain('export const _MyData =');
    expect(result).not.toContain('__REF_');
  });

  const metaBuilder = () =>
    ({
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Pet: {
              type: 'object',
              description: 'A pet',
              deprecated: true,
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
          },
        },
      },
      target: '',
      schemas: [{ name: 'Pet', schema: { $ref: '#/components/schemas/Pet' } }],
    }) satisfies Parameters<typeof generateZodSchemasInline>[0];

  it('attaches .meta({ id, description, deprecated }) on zod v4 when generateMeta is on', () => {
    const output = createOutputOptions();
    const zodOverride = output.override.zod as Record<string, unknown>;
    zodOverride.generateReusableSchemas = true;
    zodOverride.generateMeta = true;
    (output as { packageJson?: unknown }).packageJson = {
      dependencies: { zod: '4.0.0' },
    };

    const result = generateZodSchemasInline(metaBuilder(), output);

    expect(result).toContain(
      ".meta({ id: 'Pet', description: 'A pet', deprecated: true })",
    );
  });

  it('falls back to .describe() (no .meta) on zod v3 even when generateMeta is on', () => {
    const output = createOutputOptions();
    const zodOverride = output.override.zod as Record<string, unknown>;
    zodOverride.generateReusableSchemas = true;
    zodOverride.generateMeta = true;
    (output as { packageJson?: unknown }).packageJson = {
      dependencies: { zod: '3.23.0' },
    };

    const result = generateZodSchemasInline(metaBuilder(), output);

    expect(result).not.toContain('.meta(');
    expect(result).toContain(".describe('A pet')");
  });

  it('keeps the use-site .describe() chained AFTER .meta() on the named export (zod v4)', () => {
    // A `$ref` with a `description` sibling renders at the use site as
    // `<RefName>.describe('use site desc')`. The named export ends with
    // `.meta(...)` — so the full runtime form is `Pet.meta(...).describe(...)`,
    // which in zod v4 is exactly the documented pattern for "reference to Pet
    // with a context-specific description": `z.toJSONSchema` produces
    // `{ description: 'use site desc', $ref: '#/$defs/Pet' }` and the parent
    // schema stays valid at runtime. This test pins that arrangement so the
    // namedRef + emitMeta interaction can't silently regress.
    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Pet: {
              type: 'object',
              description: 'a pet',
              properties: { name: { type: 'string' } },
              required: ['name'],
            },
            Owner: {
              type: 'object',
              properties: {
                pet: {
                  $ref: '#/components/schemas/Pet',
                  description: 'the owner pet',
                },
              },
              required: ['pet'],
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Pet', schema: { $ref: '#/components/schemas/Pet' } },
        { name: 'Owner', schema: { $ref: '#/components/schemas/Owner' } },
      ],
    } satisfies Parameters<typeof generateZodSchemasInline>[0];

    const output = createOutputOptions();
    const zodOverride = output.override.zod as Record<string, unknown>;
    zodOverride.generateReusableSchemas = true;
    zodOverride.generateMeta = true;
    (output as { packageJson?: unknown }).packageJson = {
      dependencies: { zod: '4.0.0' },
    };

    const result = generateZodSchemasInline(builder, output);

    // Pet's definition carries the meta...
    expect(result).toContain(".meta({ id: 'Pet', description: 'a pet' })");
    // ...and the property use site chains describe onto the named ref —
    // `Pet.describe(...)` (NOT a fresh `.meta()` reusing Pet's id, which would
    // collide in the global registry).
    // namedRef path emits `.describe(...)` with double quotes; main path with
    // single — tolerate either so this doesn't trip on a formatter swap.
    expect(result).toMatch(/"?pet"?:\s*Pet\.describe\(['"]the owner pet['"]\)/);
    // Owner's definition still gets its own meta (no description on Owner).
    expect(result).toMatch(/export const Owner\b/);
    expect(result).toContain(".meta({ id: 'Owner' })");
  });

  it('always includes the zod import when includeZodImport is true (#3963)', () => {
    // #3963: when client: 'zod' + generateReusableSchemas + a split mode,
    // the schemas block is written to a standalone `.schemas.ts` file. Even
    // though operations emit `zod.void()` (so operationsUseZod is true), the
    // schemas file never shares the operation file's import — it must carry
    // its own. This verifies `generateZodSchemasInline` includes the zod
    // import when `includeZodImport: true` (the value split modes pass).
    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Widget: {
              type: 'object',
              properties: { id: { type: 'string' } },
              required: ['id'],
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Widget', schema: { $ref: '#/components/schemas/Widget' } },
      ],
    } satisfies Parameters<typeof generateZodSchemasInline>[0];

    const output = createOutputOptions();
    (output.override.zod as Record<string, unknown>).generateReusableSchemas =
      true;

    const result = generateZodSchemasInline(builder, output, true);
    expect(result).toMatch(/import \* as zod from ['"]zod['"]/);
    expect(result).toContain('export const Widget =');
  });

  it('omits the zod import in single mode when operations use zod (#3963)', () => {
    // The gate: `includeZodImport = isSchemasInSeparateFile || !operationsUseZod`.
    // In single mode (`isSchemasInSeparateFile = false`), when operations already
    // emit zod, the inline schemas concatenate into the same file and must not
    // duplicate the import. This verifies the `!operationsUseZod` side of the gate.
    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Widget: {
              type: 'object',
              properties: { id: { type: 'string' } },
              required: ['id'],
            },
          },
        },
      },
      target: '',
      schemas: [
        { name: 'Widget', schema: { $ref: '#/components/schemas/Widget' } },
      ],
    } satisfies Parameters<typeof generateZodSchemasInline>[0];

    const output = createOutputOptions();
    (output.override.zod as Record<string, unknown>).generateReusableSchemas =
      true;

    const result = generateZodSchemasInline(builder, output, false);

    expect(result).not.toMatch(/import \* as zod from ['"]zod['"]/);
    expect(result).toContain('export const Widget =');
  });
});

/**
 * An array response whose `items` is a composition (`allOf`/`oneOf`/`anyOf`)
 * has no `type` key. The array-peeling loop required one, so it never unwrapped
 * and the entry was discarded — the client still imported `<Op>200Item` (the TS
 * side aliases compositions happily) but no zod schema was ever written for it
 * (#2993).
 */
describe('writeZodSchemasFromVerbs — composed array item schemas', () => {
  const arrayOf = (items: unknown) => ({ type: 'array', items }) as never;

  const runWith = async (
    value: string,
    originalSchema: unknown,
  ): Promise<string[]> => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-composed-'),
    );
    const schemasPath = path.join(root, 'schemas');

    const context = {
      output: {
        override: {
          useDates: false,
          zod: { dateTimeOptions: {}, timeOptions: {} },
        },
      },
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Base: { type: 'object', properties: { id: { type: 'number' } } },
          },
        },
      } as never,
      target: '',
      workspace: root,
    } satisfies MinimalVerbsContext;

    const verbOptions = {
      listThings: {
        operationName: 'listThings',
        typeName: 'listThings',
        originalOperation: { parameters: [] },
        response: {
          types: {
            success: [{ value, originalSchema }],
            errors: [],
          },
        },
      },
    } as never;

    await writeZodSchemasFromVerbs(
      verbOptions,
      schemasPath,
      '.ts',
      '',
      createOutputOptions(),
      context,
    );

    const files = fs.existsSync(schemasPath)
      ? await fs.promises.readdir(schemasPath)
      : [];
    await fs.promises.rm(root, { recursive: true, force: true });
    return files;
  };

  it('writes the item schema for a plain inline object item', async () => {
    const files = await runWith(
      'ListThings200Item[]',
      arrayOf({ type: 'object', properties: { id: { type: 'string' } } }),
    );

    expect(files).toContain('ListThings200Item.ts');
  });

  it('writes the item schema for an allOf item', async () => {
    const files = await runWith(
      'ListThings200Item[]',
      arrayOf({
        allOf: [
          { $ref: '#/components/schemas/Base' },
          { type: 'object', properties: { extra: { type: 'string' } } },
        ],
      }),
    );

    expect(files).toContain('ListThings200Item.ts');
  });

  it('writes the item schema for a oneOf item', async () => {
    const files = await runWith(
      'ListThings200Item[]',
      arrayOf({
        oneOf: [
          { type: 'object', properties: { a: { type: 'string' } } },
          { type: 'object', properties: { b: { type: 'number' } } },
        ],
      }),
    );

    expect(files).toContain('ListThings200Item.ts');
  });

  it('writes the item schema for an anyOf item', async () => {
    const files = await runWith(
      'ListThings200Item[]',
      arrayOf({
        anyOf: [
          { type: 'object', properties: { a: { type: 'string' } } },
          { type: 'object', properties: { b: { type: 'number' } } },
        ],
      }),
    );

    expect(files).toContain('ListThings200Item.ts');
  });

  it('still leaves a $ref item to the component schema writer', async () => {
    const files = await runWith(
      'Base[]',
      arrayOf({ $ref: '#/components/schemas/Base' }),
    );

    expect(files).not.toContain('Base.ts');
  });
});

describe('formatType imports', () => {
  const output = createOutputOptions();
  output.override.formatType = {
    'date-time': {
      type: 'Dayjs',
      decode: 'dayjs',
      decodeImport: { name: 'dayjs', importPath: 'dayjs', default: true },
    },
  };
  const { override } = output;
  const schema =
    'export const Event = zod.object({ "startsAt": zod.iso.datetime({}).transform((value) => dayjs(value)) })\n';

  it('imports the functions a schema file references below its zod import', () => {
    expect(
      addFormatTypeImports(
        `import * as zod from 'zod';\n\n${schema}`,
        override,
      ),
    ).toBe(
      `import * as zod from 'zod';\nimport dayjs from 'dayjs';\n\n${schema}`,
    );
    expect(
      addFormatTypeImports(
        "import * as zod from 'zod';\n\nexport const Id = zod.uuid()\n",
        override,
      ),
    ).toBe("import * as zod from 'zod';\n\nexport const Id = zod.uuid()\n");
  });

  it('skips what the content before inlined schemas already imports', () => {
    expect(addFormatTypeImports(schema, override, '')).toBe(
      `import dayjs from 'dayjs';\n\n${schema}`,
    );
    expect(
      addFormatTypeImports(schema, override, "import dayjs from 'dayjs';\n"),
    ).toBe(schema);
    expect(
      addFormatTypeImports(schema, override, '/** Times use dayjs. */\n'),
    ).toBe(`import dayjs from 'dayjs';\n\n${schema}`);
  });

  it('reads a long whitespace run after an import keyword in linear time', () => {
    const start = performance.now();
    expect(
      addFormatTypeImports(schema, override, `import ${' '.repeat(4000)}\n`),
    ).toBe(`import dayjs from 'dayjs';\n\n${schema}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('does not suppress dayjs when an existing import uses a different local name', () => {
    for (const existingImport of [
      "import { dayjs as customDayjs } from 'dayjs';",
      "import customDayjs from 'dayjs';",
      "import * as customDayjs from 'dayjs';",
      "import { other, dayjs as customDayjs } from './date-utils';",
    ]) {
      expect(
        addFormatTypeImports(schema, override, `${existingImport}\n`),
      ).toBe(`import dayjs from 'dayjs';\n\n${schema}`);
    }
  });

  it('deduplicates an identical default import in preceding or generated content', () => {
    const existingImport = "import dayjs from 'dayjs';";
    expect(addFormatTypeImports(schema, override, `${existingImport}\n`)).toBe(
      schema,
    );
    expect(addFormatTypeImports(`${existingImport}\n${schema}`, override)).toBe(
      `${existingImport}\n${schema}`,
    );
  });

  it('rejects the same local name imported from a different module', () => {
    expect(() =>
      addFormatTypeImports(
        schema,
        override,
        "import dayjs from './date-utils';\n",
      ),
    ).toThrow(
      /Format-type import "dayjs" from "dayjs".*local name "dayjs".*"\.\/date-utils".*distinct import alias/,
    );
  });

  it('rejects a different exported binding using the same local name', () => {
    for (const existingImport of [
      "import * as dayjs from 'dayjs';",
      "import { dayjs } from 'dayjs';",
      "import { customDayjs as dayjs } from 'dayjs';",
      "import { other, customDayjs as dayjs } from './date-utils';",
    ]) {
      expect(() =>
        addFormatTypeImports(schema, override, `${existingImport}\n`),
      ).toThrow(
        /Format-type import "dayjs".*local name "dayjs".*distinct import alias/,
      );
    }
  });

  it('does not treat a type-only import as an existing runtime binding', () => {
    expect(() =>
      addFormatTypeImports(
        schema,
        override,
        "import type dayjs from 'dayjs';\n",
      ),
    ).toThrow(
      /local name "dayjs".*distinct import alias.*type-only import to a value import/,
    );
  });

  it('imports the mapped type a recursive schema is pinned to', () => {
    const typed = {
      ...override,
      formatType: {
        'date-time': {
          type: 'Dayjs',
          import: { name: 'Dayjs', importPath: 'dayjs' },
        },
      },
    };
    const pinned =
      'export type Node = { at: Dayjs; children?: Node[] };\n\nexport const Node: zod.ZodType<Node> = zod.object({})\n';
    expect(addFormatTypeImports(pinned, typed)).toBe(
      `import type { Dayjs } from 'dayjs';\n\n${pinned}`,
    );
  });

  it('deduplicates matching type imports and accepts a matching value import', () => {
    const typed = {
      ...override,
      formatType: {
        'date-time': {
          type: 'Dayjs',
          import: { name: 'Dayjs', importPath: 'dayjs' },
        },
      },
    };
    const pinned =
      'export type Node = { at: Dayjs; children?: Node[] };\n\nexport const Node: zod.ZodType<Node> = zod.object({})\n';

    for (const existingImport of [
      "import type { Dayjs } from 'dayjs';",
      "import { type Dayjs } from 'dayjs';",
      "import { Dayjs } from 'dayjs';",
    ]) {
      expect(addFormatTypeImports(pinned, typed, `${existingImport}\n`)).toBe(
        pinned,
      );
    }
  });

  it('rejects incompatible type imports with the same local binding', () => {
    const typed = {
      ...override,
      formatType: {
        'date-time': {
          type: 'Dayjs',
          import: { name: 'Dayjs', importPath: 'dayjs' },
        },
      },
    };
    const pinned =
      'export type Node = { at: Dayjs; children?: Node[] };\n\nexport const Node: zod.ZodType<Node> = zod.object({})\n';

    for (const existingImport of [
      "import type { Dayjs } from './date-utils';",
      "import { OtherDayjs as Dayjs } from 'dayjs';",
    ]) {
      expect(() =>
        addFormatTypeImports(pinned, typed, `${existingImport}\n`),
      ).toThrow(
        /Format-type import "Dayjs".*local name "Dayjs".*distinct import alias/,
      );
    }
  });

  it('imports a type its decode also imports as a value once', () => {
    const temporal = { name: 'Temporal', importPath: 'temporal-polyfill' };
    const typed = {
      ...override,
      formatType: {
        date: {
          type: 'Temporal.PlainDate',
          import: temporal,
          decode: 'Temporal.PlainDate.from',
          decodeImport: temporal,
        },
      },
    };
    const content =
      'export const Event = zod.object({ "day": zod.iso.date().transform((value) => Temporal.PlainDate.from(value)) })\n';
    expect(addFormatTypeImports(content, typed)).toBe(
      `import { Temporal } from 'temporal-polyfill';\n\n${content}`,
    );
  });

  it('rejects incompatible value and type imports generated for one binding', () => {
    const typed = {
      ...override,
      formatType: {
        date: {
          type: 'Temporal.PlainDate',
          import: { name: 'Temporal', importPath: './temporal-types' },
          decode: 'Temporal.PlainDate.from',
          decodeImport: {
            name: 'Temporal',
            importPath: 'temporal-polyfill',
          },
        },
      },
    };
    const content =
      'export const Event = zod.object({ "day": zod.iso.date().transform((value) => Temporal.PlainDate.from(value)) })\n';

    expect(() => addFormatTypeImports(content, typed)).toThrow(
      /Format-type import "Temporal".*"\.\/temporal-types".*local name "Temporal".*"temporal-polyfill".*distinct import alias/,
    );
  });

  it('writes the imports into a schema file', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    const schemasPath = path.join(root, 'schemas');

    try {
      await writeZodSchemas(
        {
          spec: {
            openapi: '3.1.0',
            info: { title: 'test', version: '1.0.0' },
          },
          target: '',
          schemas: [
            {
              name: 'Event',
              schema: {
                type: 'object',
                properties: {
                  startsAt: { type: 'string', format: 'date-time' },
                },
              },
            },
          ],
        },
        schemasPath,
        '.ts',
        '',
        output,
      );

      expect(
        await fs.promises.readFile(path.join(schemasPath, 'Event.ts'), 'utf8'),
      ).toContain("import * as zod from 'zod';\nimport dayjs from 'dayjs';\n");
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
});

describe('override.useBrandedTypes on zod component schemas (#4534)', () => {
  const brandSpec = {
    openapi: '3.1.0',
    info: { title: 'test', version: '1.0.0' },
    components: {
      schemas: {
        CharacterID: { type: 'string', maxLength: 64 },
        MessageID: { type: 'string', format: 'uuid' },
        Label: { type: 'string', default: 'none' },
        NullableID: { type: ['string', 'null'] },
        NullableAmount: { type: ['number', 'null'] },
        ReferenceDefault: {
          type: 'object',
          properties: {
            id: { $ref: '#/components/schemas/CharacterID', default: 'wire' },
          },
        },
        Record: {
          type: 'object',
          required: ['character', 'message'],
          properties: {
            character: { $ref: '#/components/schemas/CharacterID' },
            message: { $ref: '#/components/schemas/MessageID' },
          },
        },
      },
    },
  };
  const createBrandBuilder = () =>
    ({
      spec: brandSpec,
      target: '',
      schemas: Object.entries(brandSpec.components.schemas).map(
        ([name, schema]) => ({ name, schema }),
      ),
    }) as Parameters<typeof writeZodSchemas>[0];
  const createBrandOptions = ({
    reusable,
    branded = true,
  }: {
    reusable: boolean;
    branded?: boolean;
  }) => {
    const options = createOutputOptions();
    options.override.useBrandedTypes = branded;
    options.override.zod.generateReusableSchemas = reusable;
    return options;
  };
  const expectBrands = (content: string) => {
    expect(content).toMatch(
      /export const CharacterID = [^\n]*\.brand\("CharacterID"\)/,
    );
    expect(content).toMatch(
      /export const MessageID = [^\n]*\.brand\("MessageID"\)/,
    );
    // A `default` and an object are not brandable, as in the TS output.
    expect(content).not.toContain('.brand("Label")');
    expect(content).not.toContain('.brand("Record")');
  };
  const writeAll = async (options: Parameters<typeof writeZodSchemas>[4]) => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-brand-'),
    );
    try {
      const schemasPath = path.join(root, 'schemas');
      await writeZodSchemas(
        createBrandBuilder(),
        schemasPath,
        '.ts',
        '',
        options,
      );
      const files = await Promise.all(
        Object.keys(brandSpec.components.schemas).map((name) =>
          fs.promises.readFile(path.join(schemasPath, `${name}.ts`), 'utf8'),
        ),
      );
      return files.join('\n');
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  };

  it.each([false, true])(
    'brands named primitive schemas written per file (reusable: %s)',
    async (reusable) => {
      expectBrands(await writeAll(createBrandOptions({ reusable })));
    },
  );

  it.each([false, true])(
    'brands named primitive schemas written inline (reusable: %s)',
    (reusable) => {
      expectBrands(
        generateZodSchemasInline(
          createBrandBuilder(),
          createBrandOptions({ reusable }),
        ),
      );
    },
  );

  it.each([3, 4] as const)(
    'brands before nullable wrappers and preserves reference defaults in Zod %s',
    async (version) => {
      for (const reusable of [false, true]) {
        const options = createBrandOptions({ reusable });
        options.override.zod.version = version;
        for (const content of [
          generateZodSchemasInline(createBrandBuilder(), options),
          await writeAll(options),
        ]) {
          for (const name of ['NullableID', 'NullableAmount']) {
            const brand =
              version === 4 ? `.brand("${name}")` : `.brand<"${name}">()`;
            expect(content).toContain(`${brand}.nullable()`);
          }
          if (reusable) {
            expect(content).toContain(
              `CharacterID.${version === 4 ? 'prefault' : 'default'}(`,
            );
          }
        }
      }
    },
  );

  it('preserves unbranded reusable reference defaults', () => {
    const content = generateZodSchemasInline(
      createBrandBuilder(),
      createBrandOptions({ reusable: true, branded: false }),
    );
    expect(content).toContain('CharacterID.default(');
    expect(content).not.toContain('.prefault(');
  });

  it('keeps the reusable schema statement terminated after the brand', () => {
    expect(
      generateZodSchemasInline(
        createBrandBuilder(),
        createBrandOptions({ reusable: true }),
      ),
    ).toMatch(/\.brand\("CharacterID"\);\n/);
  });

  it('uses the zod v3 brand syntax for zod v3', () => {
    const options = createBrandOptions({ reusable: false });
    options.override.zod.version = 3;
    expect(generateZodSchemasInline(createBrandBuilder(), options)).toContain(
      '.brand<"CharacterID">()',
    );
  });

  it('leaves schemas unbranded without useBrandedTypes', async () => {
    for (const reusable of [false, true]) {
      const options = createBrandOptions({ reusable, branded: false });
      expect(await writeAll(options)).not.toContain('.brand(');
      expect(
        generateZodSchemasInline(createBrandBuilder(), options),
      ).not.toContain('.brand(');
    }
  });
});

describe('write-zod-specs refinement import bindings', () => {
  it.each([false, true])(
    'emits and deduplicates imports for inline and standalone component schemas (reusable: %s)',
    async (reusable) => {
      const root = await fs.promises.mkdtemp(
        path.join(tmpdir(), 'orval-zod-refinement-imports-'),
      );
      try {
        const output = createOptionsWithImportBindings();
        output.override.zod.generateReusableSchemas = reusable;
        const builder = createImportBindingsBuilder();

        const inline = generateZodSchemasInline(builder, output);
        expect(matchingValidatorImports(inline)).toHaveLength(1);
        expect(inline.indexOf('import { validateImportedValue }')).toBeLessThan(
          inline.indexOf('export const UserSchema ='),
        );
        expect(inline).toContain('validateImportedValue(value)');

        const schemasPath = path.join(root, 'schemas');
        await writeZodSchemas(builder, schemasPath, '.ts', '', output);
        const content = await fs.promises.readFile(
          path.join(schemasPath, 'UserSchema.ts'),
          'utf8',
        );
        expect(matchingValidatorImports(content)).toHaveLength(1);
        expect(content).toContain('validateImportedValue(value)');
        expect(
          content.indexOf('import { validateImportedValue }'),
        ).toBeLessThan(content.indexOf('export const UserSchema ='));
      } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
      }
    },
  );

  it('emits refinement imports only in the reusable schema file that needs them', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-reusable-imports-'),
    );
    try {
      const options = createOptionsWithImportBindings();
      options.override.zod.generateReusableSchemas = true;
      const spec = {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Pet: {
              type: 'object' as const,
              properties: { owner: { $ref: '#/components/schemas/Owner' } },
              required: ['owner'],
            },
            Owner: { type: 'string' as const },
          },
        },
      };
      const builder: Parameters<typeof writeZodSchemas>[0] = {
        spec,
        target: '',
        schemas: [
          { name: 'Pet', schema: spec.components.schemas.Pet },
          { name: 'Owner', schema: spec.components.schemas.Owner },
        ],
      };
      const schemasPath = path.join(root, 'schemas');
      await writeZodSchemas(builder, schemasPath, '.ts', '', options);
      const pet = await fs.promises.readFile(
        path.join(schemasPath, 'Pet.ts'),
        'utf8',
      );
      const owner = await fs.promises.readFile(
        path.join(schemasPath, 'Owner.ts'),
        'utf8',
      );
      expect(matchingValidatorImports(pet)).toHaveLength(0);
      expect(matchingValidatorImports(owner)).toHaveLength(1);
      expect(pet).toMatch(/import\s*\{\s*Owner\s*\}\s*from/);
      expect(owner).toContain('validateImportedValue(value)');
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('renders namespace and default refinement imports at module scope', () => {
    const builder = createImportBindingsBuilder();
    const options = createOutputOptions();
    options.override.zod.schemaExtension = [
      {
        type: 'string',
        format: '',
        validatorsGenerator: () => [
          {
            callable: (value: unknown) =>
              importedValidatorNamespace.check(value),
            bindings: {
              $imports: [
                "import * as importedValidatorNamespace from './checks';",
              ],
            },
          },
          {
            callable: (value: unknown) => importedDefaultValidator(value),
            bindings: {
              $imports: [
                "import importedDefaultValidator from './default-validator';",
              ],
            },
          },
        ],
      },
    ];
    const content = generateZodSchemasInline(builder, options);
    expect(content).toMatch(
      /import \* as importedValidatorNamespace from ['"]\.\/checks['"]/,
    );
    expect(content).toMatch(
      /import importedDefaultValidator from ['"]\.\/default-validator['"]/,
    );
    expect(content).toContain('importedValidatorNamespace.check(value)');
    expect(content).toContain('importedDefaultValidator(value)');
  });

  it('writes refinement imports for operation query and body schemas', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-operation-imports-'),
    );
    try {
      const options = createOptionsWithImportBindings();
      const spec = createImportBindingsBuilder().spec;
      const context: WriteZodSchemasFromVerbsContext = {
        output: {
          override: {
            zod: { dateTimeOptions: {}, timeOptions: {} },
          },
        },
        spec,
        target: '',
        workspace: root,
      };
      const verbs = {
        submit: {
          operationName: 'submit',
          typeName: 'submit',
          originalOperation: {
            parameters: [
              {
                name: 'search',
                in: 'query' as const,
                required: true,
                schema: { type: 'string' as const },
              },
            ],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object' as const,
                    properties: { label: { type: 'string' as const } },
                  },
                },
              },
            },
          },
          response: { types: { success: [], errors: [] } },
        },
      } satisfies Parameters<typeof writeZodSchemasFromVerbs>[0];
      const schemasPath = path.join(root, 'schemas');
      await writeZodSchemasFromVerbs(
        verbs,
        schemasPath,
        '.ts',
        '',
        options,
        context,
      );
      for (const name of ['SubmitParams', 'SubmitBody']) {
        const content = await fs.promises.readFile(
          path.join(schemasPath, `${name}.ts`),
          'utf8',
        );
        expect(matchingValidatorImports(content)).toHaveLength(1);
        expect(content).toContain('validateImportedValue(value)');
      }
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('deduplicates imports across components and operations in single-file mode', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-single-imports-'),
    );
    try {
      const options = createOptionsWithImportBindings();
      options.override.zod.generateReusableSchemas = true;
      const builder = createImportBindingsBuilder();
      const context: WriteZodSchemasFromVerbsContext = {
        output: {
          override: {
            zod: { dateTimeOptions: {}, timeOptions: {} },
          },
        },
        spec: builder.spec,
        target: '',
        workspace: root,
      };
      const verbs = {
        submit: {
          operationName: 'submit',
          typeName: 'submit',
          originalOperation: {
            parameters: [],
            requestBody: {
              content: {
                'application/json': {
                  schema: { type: 'string' as const },
                },
              },
            },
          },
          response: { types: { success: [], errors: [] } },
        },
      } satisfies Parameters<typeof writeZodSchemasSingle>[1];
      const filePath = path.join(root, 'schemas.ts');
      await writeZodSchemasSingle(
        builder,
        verbs,
        filePath,
        '.ts',
        '',
        options,
        context,
      );
      const content = await fs.promises.readFile(filePath, 'utf8');
      expect(matchingValidatorImports(content)).toHaveLength(1);
      expect(content).toContain('export const UserSchema =');
      expect(content).toContain('export const SubmitBody =');
      expect(content.indexOf('import { validateImportedValue }')).toBeLessThan(
        content.indexOf('export const UserSchema ='),
      );
      expect(content.indexOf('import { validateImportedValue }')).toBeLessThan(
        content.indexOf('export const SubmitBody ='),
      );
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('rejects conflicting imports across components and operations before writing', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-import-conflict-'),
    );
    try {
      const options = createOptionsWithImportBindings();
      const builder = createImportBindingsBuilder();
      const context: WriteZodSchemasFromVerbsContext = {
        output: {
          override: { zod: { dateTimeOptions: {}, timeOptions: {} } },
        },
        spec: builder.spec,
        target: '',
        workspace: root,
      };
      const verbs = {
        submit: {
          operationName: 'submit',
          typeName: 'submit',
          originalOperation: {
            parameters: [],
            requestBody: {
              content: {
                'application/json': {
                  schema: { type: 'string' as const },
                },
              },
            },
          },
          override: {
            zod: {
              generate: options.override.zod.generate,
              schemaExtension: [
                {
                  type: 'string' as const,
                  format: '',
                  validatorsGenerator: () => ({
                    callable: (value: unknown) => validateImportedValue(value),
                    bindings: {
                      $imports: [
                        "import { validateImportedValue } from './other-validators';",
                      ],
                    },
                  }),
                },
              ],
            },
          },
          response: { types: { success: [], errors: [] } },
        },
      } satisfies Parameters<typeof writeZodSchemasSingle>[1];
      const filePath = path.join(root, 'schemas.ts');
      await expect(
        writeZodSchemasSingle(
          builder,
          verbs,
          filePath,
          '.ts',
          '',
          options,
          context,
        ),
      ).rejects.toThrow(
        /Conflicting callable imports for validateImportedValue/,
      );
      expect(fs.existsSync(filePath)).toBe(false);
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'rejects refinement imports shadowing generated schema declarations (reusable: %s)',
    async (reusable) => {
      const root = await fs.promises.mkdtemp(
        path.join(tmpdir(), 'orval-zod-schema-import-collision-'),
      );
      try {
        const UserSchema = validateImportedValue;
        const options = createOptionsWithCustomImportBinding(
          "import { UserSchema } from './validators';",
          (value) => UserSchema(value),
        );
        options.override.zod.generateReusableSchemas = reusable;
        const builder = createImportBindingsBuilder();
        const collision =
          /Refinement import "UserSchema".*local name "UserSchema".*alias to "UserSchemaRefinement"/;

        expect(() => generateZodSchemasInline(builder, options)).toThrow(
          collision,
        );
        await expect(
          writeZodSchemas(
            builder,
            path.join(root, 'schemas'),
            '.ts',
            '',
            options,
          ),
        ).rejects.toThrow(collision);
      } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
      }
    },
  );

  it('rejects refinement imports shadowing generated constraint constants', () => {
    const DefaultedSchemaDefault = validateImportedValue;
    const options = createOptionsWithCustomImportBinding(
      "import { DefaultedSchemaDefault } from './validators';",
      (value) => DefaultedSchemaDefault(value),
    );
    const builder = {
      spec: {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
      },
      target: '',
      schemas: [
        {
          name: 'DefaultedSchema',
          schema: { type: 'string' as const, default: 'hello' },
        },
      ],
    } satisfies Parameters<typeof writeZodSchemas>[0];

    expect(() => generateZodSchemasInline(builder, options)).toThrow(
      /Refinement import "DefaultedSchemaDefault".*local name "DefaultedSchemaDefault".*alias to "DefaultedSchemaDefaultRefinement"/,
    );
  });

  it('rejects imports shadowing the zod namespace, including aliased imports', () => {
    const zod = validateImportedValue;
    const options = createOptionsWithCustomImportBinding(
      "import { validateImportedValue as zod } from './validators';",
      (value) => zod(value),
    );

    expect(() =>
      generateZodSchemasInline(createImportBindingsBuilder(), options),
    ).toThrow(/Callable imports cannot shadow the Zod namespace/);
  });

  it('rejects refinements shadowing sibling imports in reusable schema files', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-sibling-import-collision-'),
    );
    try {
      const Owner = validateImportedValue;
      const options = createOptionsWithCustomImportBinding(
        "import { Owner } from './validators';",
        (value) => Owner(value),
      );
      options.override.zod.generateReusableSchemas = true;
      const spec = {
        openapi: '3.1.0',
        info: { title: 'test', version: '1.0.0' },
        components: {
          schemas: {
            Pet: {
              type: 'object' as const,
              properties: {
                nickname: { type: 'string' as const },
                owner: { $ref: '#/components/schemas/Owner' },
              },
            },
            Owner: { type: 'number' as const },
          },
        },
      };
      const builder = {
        spec,
        target: '',
        schemas: [
          { name: 'Pet', schema: spec.components.schemas.Pet },
          { name: 'Owner', schema: spec.components.schemas.Owner },
        ],
      } satisfies Parameters<typeof writeZodSchemas>[0];

      await expect(
        writeZodSchemas(
          builder,
          path.join(root, 'schemas'),
          '.ts',
          '',
          options,
        ),
      ).rejects.toThrow(
        /Refinement import "Owner".*local name "Owner".*alias to "OwnerRefinement"/,
      );
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('checks names across components and operations sharing a single file', async () => {
    const root = await fs.promises.mkdtemp(
      path.join(tmpdir(), 'orval-zod-single-name-collision-'),
    );
    try {
      const SubmitBody = validateImportedValue;
      const options = createOptionsWithCustomImportBinding(
        "import { SubmitBody } from './validators';",
        (value) => SubmitBody(value),
      );
      const builder = createImportBindingsBuilder();
      const context: WriteZodSchemasFromVerbsContext = {
        output: { override: { zod: { dateTimeOptions: {}, timeOptions: {} } } },
        spec: builder.spec,
        target: '',
        workspace: root,
      };
      const verbs = {
        submit: {
          operationName: 'submit',
          typeName: 'submit',
          originalOperation: {
            parameters: [],
            requestBody: {
              content: {
                'application/json': { schema: { type: 'number' as const } },
              },
            },
          },
          response: { types: { success: [], errors: [] } },
        },
      } satisfies Parameters<typeof writeZodSchemasSingle>[1];
      const filePath = path.join(root, 'schemas.ts');

      // The import only collides once the operation export joins the module.
      expect(() => generateZodSchemasInline(builder, options)).not.toThrow();
      await expect(
        writeZodSchemasSingle(
          builder,
          verbs,
          filePath,
          '.ts',
          '',
          options,
          context,
        ),
      ).rejects.toThrow(
        /Refinement import "SubmitBody".*local name "SubmitBody".*alias to "SubmitBodyRefinement"/,
      );
      expect(fs.existsSync(filePath)).toBe(false);
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  it('preserves a noncolliding explicit import alias and its callable reference', () => {
    const validateAsAlias = validateImportedValue;
    const options = createOptionsWithCustomImportBinding(
      "import { validateImportedValue as validateAsAlias } from './validators';",
      (value) => validateAsAlias(value),
    );
    const content = generateZodSchemasInline(
      createImportBindingsBuilder(),
      options,
    );

    expect(content).toMatch(
      /import \{ validateImportedValue as validateAsAlias \} from ['"]\.\/validators['"]/,
    );
    expect(content).toContain('validateAsAlias(value)');
    expect(content).not.toContain('validateAsAliasRefinement');
  });
});

describe('writeZodSchemaRoutesBarrel', () => {
  it('exports colliding schemas by their allocated basenames', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    try {
      const plan = createSchemaOutputPlan({
        basePath: root,
        schemas: [
          {
            name: 'UserDTO',
            kind: 'schema',
            model: 'export type UserDTO = { id: string };',
            imports: [],
            schema: { type: 'object', properties: { id: { type: 'string' } } },
          },
          {
            name: 'UserDto',
            kind: 'schema',
            model: 'export type UserDto = { id: number };',
            imports: [],
            schema: { type: 'object', properties: { id: { type: 'number' } } },
          },
        ],
        routes: { default: 'models' },
        namingConvention: NamingConvention.KEBAB_CASE,
        fileExtension: '.ts',
        indexFiles: true,
      });

      await writeZodSchemaRoutesBarrel(
        plan,
        '.ts',
        '',
        ['UserDTO', 'UserDto'],
        NamingConvention.KEBAB_CASE,
      );

      const barrel = await fs.promises.readFile(
        path.join(root, 'models', 'index.ts'),
        'utf8',
      );
      expect(barrel).toContain("export * from './user-dto';");
      expect(barrel).toContain("export * from './user-dto-2';");
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
  it('exports the module when the configured extension is empty', async () => {
    const root = await fs.promises.mkdtemp(path.join(tmpdir(), 'orval-zod-'));
    try {
      const plan = createSchemaOutputPlan({
        basePath: root,
        schemas: [
          {
            name: 'User',
            kind: 'schema',
            model: 'export type User = { id: string };',
            imports: [],
            schema: { type: 'object', properties: { id: { type: 'string' } } },
          },
        ],
        routes: { default: 'models' },
        namingConvention: NamingConvention.KEBAB_CASE,
        fileExtension: '.ts',
        indexFiles: true,
      });

      await writeZodSchemaRoutesBarrel(
        plan,
        '',
        '',
        ['User'],
        NamingConvention.KEBAB_CASE,
      );

      const barrel = await fs.promises.readFile(
        path.join(root, 'models', 'index.ts'),
        'utf8',
      );
      expect(barrel).toContain("export * from './user';");
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });
});
