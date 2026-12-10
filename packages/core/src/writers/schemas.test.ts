import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

const outputFile = async (file: string, content: string) => {
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  await fs.promises.writeFile(file, content);
};

import { generateSchemasDefinition } from '../generators/schema-definition';
import { createTestContextSpec } from '../test-utils';
import { type GeneratorSchema, NamingConvention } from '../types';
import { createSchemaOutputPlan } from './schema-output-plan';
import {
  fixCrossDirectoryImports,
  fixRegularSchemaImports,
  splitSchemasByType,
  writeRoutedSchemas,
  writeSchemas,
} from './schemas';

const createMockSchema = (name: string): GeneratorSchema => ({
  name,
  model: `export type ${name} = {};`,
  imports: [],
  schema: {},
});

describe('splitSchemasByType', () => {
  it('should return empty arrays for empty input', () => {
    const result = splitSchemasByType([]);
    expect(result.regularSchemas).toEqual([]);
    expect(result.operationSchemas).toEqual([]);
  });

  it('should classify *Params as operation schemas', () => {
    const schemas = [
      createMockSchema('GetUserParams'),
      createMockSchema('ListUsersParams'),
      createMockSchema('User'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'GetUserParams',
      'ListUsersParams',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['User']);
  });

  it('should classify *Body as operation schemas', () => {
    const schemas = [
      createMockSchema('CreateUserBody'),
      createMockSchema('UpdatePostBody'),
      createMockSchema('Post'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'CreateUserBody',
      'UpdatePostBody',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['Post']);
  });

  it('should classify *Parameter as operation schemas', () => {
    const schemas = [
      createMockSchema('PageParameter'),
      createMockSchema('LimitParameter'),
      createMockSchema('Pagination'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'PageParameter',
      'LimitParameter',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['Pagination']);
  });

  it('should classify *Query as operation schemas', () => {
    const schemas = [
      createMockSchema('SearchQuery'),
      createMockSchema('FilterQuery'),
      createMockSchema('QueryResult'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'SearchQuery',
      'FilterQuery',
    ]);
    // QueryResult doesn't end with Query, so it's a regular schema
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['QueryResult']);
  });

  it('should classify *Header as operation schemas', () => {
    const schemas = [
      createMockSchema('AuthHeader'),
      createMockSchema('ContentTypeHeader'),
      createMockSchema('HeaderInfo'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'AuthHeader',
      'ContentTypeHeader',
    ]);
    // HeaderInfo doesn't end with Header, so it's regular
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['HeaderInfo']);
  });

  it('should classify *Response and *Response{N} as operation schemas', () => {
    const schemas = [
      createMockSchema('GetUser200Response'),
      createMockSchema('NotFoundResponse'),
      createMockSchema('ErrorResponse'),
      createMockSchema('UserResponseDto'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'GetUser200Response',
      'NotFoundResponse',
      'ErrorResponse',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual([
      'UserResponseDto',
    ]);
  });

  it('should be case-insensitive for pattern matching (except Body)', () => {
    const schemas = [
      createMockSchema('getUserPARAMS'),
      createMockSchema('CreateUserBody'), // Body pattern is case-sensitive to avoid "Antibody"
      createMockSchema('User'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'getUserPARAMS',
      'CreateUserBody',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['User']);
  });

  it('should correctly separate mixed schema types', () => {
    const schemas = [
      createMockSchema('User'),
      createMockSchema('GetUserParams'),
      createMockSchema('Post'),
      createMockSchema('CreatePostBody'),
      createMockSchema('Comment'),
      createMockSchema('GetPosts200Response'),
      createMockSchema('Tag'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.regularSchemas.map((s) => s.name)).toEqual([
      'User',
      'Post',
      'Comment',
      'Tag',
    ]);
    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'GetUserParams',
      'CreatePostBody',
      'GetPosts200Response',
    ]);
  });

  it('should preserve schema properties when splitting', () => {
    const schema: GeneratorSchema = {
      name: 'GetUserParams',
      model: 'export type GetUserParams = { id: string };',
      imports: [{ name: 'SomeType', importPath: './some-type' }],
      schema: { type: 'object' },
      dependencies: ['SomeType'],
    };

    const result = splitSchemasByType([schema]);

    expect(result.operationSchemas[0]).toEqual(schema);
  });

  it('should classify union body types (BodyOne, BodyTwo) as operation schemas', () => {
    const schemas = [
      createMockSchema('PostUserBodyOne'),
      createMockSchema('PostUserBodyTwo'),
      createMockSchema('CreateOrderBodyItem'),
      createMockSchema('UserProfile'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'PostUserBodyOne',
      'PostUserBodyTwo',
      'CreateOrderBodyItem',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['UserProfile']);
  });

  it('should classify status code types as operation schemas', () => {
    const schemas = [
      createMockSchema('200'),
      createMockSchema('404'),
      createMockSchema('500'),
      createMockSchema('User'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      '200',
      '404',
      '500',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['User']);
  });

  it('should classify union response types (200One, 200Two) as operation schemas', () => {
    const schemas = [
      createMockSchema('GetUser200One'),
      createMockSchema('GetUser200Two'),
      createMockSchema('PostOrder404Item'),
      createMockSchema('UserDto'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'GetUser200One',
      'GetUser200Two',
      'PostOrder404Item',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['UserDto']);
  });

  it('should classify HTTP verb + status code patterns as operation schemas', () => {
    const schemas = [
      createMockSchema('getApiUsers200'),
      createMockSchema('postApiOrders201'),
      createMockSchema('deleteApiItem404'),
      createMockSchema('ApiClient'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'getApiUsers200',
      'postApiOrders201',
      'deleteApiItem404',
    ]);
    expect(result.regularSchemas.map((s) => s.name)).toEqual(['ApiClient']);
  });

  it('should NOT classify PostgreSQL/Postfix domain types as operation schemas', () => {
    const schemas = [
      createMockSchema('PostgreSQLDataConnection'),
      createMockSchema('PostgreSQLConfig'),
      createMockSchema('PostfixServer'),
      createMockSchema('GetUserParams'),
    ];

    const result = splitSchemasByType(schemas);

    expect(result.regularSchemas.map((s) => s.name)).toEqual([
      'PostgreSQLDataConnection',
      'PostgreSQLConfig',
      'PostfixServer',
    ]);
    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'GetUserParams',
    ]);
  });

  it('should NOT classify words ending in "body" as operation schemas', () => {
    const schemas = [
      createMockSchema('Antibody'),
      createMockSchema('Somebody'),
      createMockSchema('AntibodyTest'),
      createMockSchema('CreateUserBody'), // This SHOULD be operation schema
      createMockSchema('BodyOne'), // This SHOULD be operation schema
    ];

    const result = splitSchemasByType(schemas);

    expect(result.regularSchemas.map((s) => s.name)).toEqual([
      'Antibody',
      'Somebody',
      'AntibodyTest',
    ]);
    expect(result.operationSchemas.map((s) => s.name)).toEqual([
      'CreateUserBody',
      'BodyOne',
    ]);
  });
});

describe('fixCrossDirectoryImports', () => {
  const createSchemaWithImports = (
    name: string,
    importNames: string[],
  ): GeneratorSchema => ({
    name,
    model: `export type ${name} = {};`,
    imports: importNames.map((n) => ({ name: n })),
    schema: {},
  });

  it('should fix imports from operation schemas to regular schemas', () => {
    const opSchemas = [
      createSchemaWithImports('GetUserParams', ['User', 'OtherParam']),
    ];
    const regularSchemaNames = new Set(['User']);

    fixCrossDirectoryImports(
      opSchemas,
      regularSchemaNames,
      './models',
      './models/params',
      NamingConvention.CAMEL_CASE,
      '.ts',
    );

    expect(opSchemas[0].imports).toEqual([
      { name: 'User', importPath: '../user' },
      { name: 'OtherParam' },
    ]);
  });

  it('should handle deeper directory nesting', () => {
    const opSchemas = [createSchemaWithImports('GetUserParams', ['User'])];
    const regularSchemaNames = new Set(['User']);

    fixCrossDirectoryImports(
      opSchemas,
      regularSchemaNames,
      './src/models',
      './src/models/api/params',
      NamingConvention.CAMEL_CASE,
      '.ts',
    );

    expect(opSchemas[0].imports[0].importPath).toBe('../../user');
  });

  it('should respect naming convention', () => {
    const opSchemas = [createSchemaWithImports('GetUserParams', ['UserInfo'])];
    const regularSchemaNames = new Set(['UserInfo']);

    fixCrossDirectoryImports(
      opSchemas,
      regularSchemaNames,
      './models',
      './models/params',
      NamingConvention.PASCAL_CASE,
      '.ts',
    );

    expect(opSchemas[0].imports[0].importPath).toBe('../UserInfo');
  });

  it('should not modify imports that are not regular schemas', () => {
    const opSchemas = [
      createSchemaWithImports('GetUserParams', ['OtherParams', 'SomeBody']),
    ];
    const regularSchemaNames = new Set(['User']);

    fixCrossDirectoryImports(
      opSchemas,
      regularSchemaNames,
      './models',
      './models/params',
      NamingConvention.CAMEL_CASE,
      '.ts',
    );

    expect(opSchemas[0].imports).toEqual([
      { name: 'OtherParams' },
      { name: 'SomeBody' },
    ]);
  });

  it('should handle multiple schemas with multiple imports', () => {
    const opSchemas = [
      createSchemaWithImports('GetUserParams', ['User', 'Role']),
      createSchemaWithImports('CreatePostBody', ['Post', 'Author']),
    ];
    const regularSchemaNames = new Set(['User', 'Post', 'Role']);

    fixCrossDirectoryImports(
      opSchemas,
      regularSchemaNames,
      './models',
      './models/params',
      NamingConvention.CAMEL_CASE,
      '.ts',
    );

    expect(opSchemas[0].imports).toEqual([
      { name: 'User', importPath: '../user' },
      { name: 'Role', importPath: '../role' },
    ]);
    expect(opSchemas[1].imports).toEqual([
      { name: 'Post', importPath: '../post' },
      { name: 'Author' },
    ]);
  });

  it('should include custom file extension in import path', () => {
    const opSchemas = [
      createSchemaWithImports('GetUserParams', ['User', 'OtherParam']),
    ];
    const regularSchemaNames = new Set(['User']);

    fixCrossDirectoryImports(
      opSchemas,
      regularSchemaNames,
      './models',
      './models/params',
      NamingConvention.CAMEL_CASE,
      '.gen.ts',
    );

    expect(opSchemas[0].imports).toEqual([
      { name: 'User', importPath: '../user.gen' },
      { name: 'OtherParam' },
    ]);
  });

  it('should include non-.ts file extension in import path', () => {
    const opSchemas = [createSchemaWithImports('GetUserParams', ['User'])];
    const regularSchemaNames = new Set(['User']);

    fixCrossDirectoryImports(
      opSchemas,
      regularSchemaNames,
      './models',
      './models/params',
      NamingConvention.CAMEL_CASE,
      '.mjs',
    );

    expect(opSchemas[0].imports[0].importPath).toBe('../user.mjs');
  });
});

describe('fixRegularSchemaImports', () => {
  const createSchemaWithImports = (
    name: string,
    importNames: string[],
  ): GeneratorSchema => ({
    name,
    model: `export type ${name} = {};`,
    imports: importNames.map((n) => ({ name: n })),
    schema: {},
  });

  it('should fix imports from regular schemas to operation schemas', () => {
    const regularSchemas = [
      createSchemaWithImports('PythonExecutionWebRequest', [
        'Context',
        'PythonExecutionWebRequestParams',
      ]),
    ];
    const operationSchemaNames = new Set(['PythonExecutionWebRequestParams']);

    fixRegularSchemaImports(
      regularSchemas,
      operationSchemaNames,
      './models',
      './models/operations',
      NamingConvention.CAMEL_CASE,
      '.ts',
    );

    expect(regularSchemas[0].imports).toEqual([
      { name: 'Context' },
      {
        name: 'PythonExecutionWebRequestParams',
        importPath: './operations/pythonExecutionWebRequestParams',
      },
    ]);
  });

  it('should handle deeper directory nesting', () => {
    const regularSchemas = [createSchemaWithImports('User', ['GetUserParams'])];
    const operationSchemaNames = new Set(['GetUserParams']);

    fixRegularSchemaImports(
      regularSchemas,
      operationSchemaNames,
      './src/models',
      './src/models/api/params',
      NamingConvention.CAMEL_CASE,
      '.ts',
    );

    expect(regularSchemas[0].imports[0].importPath).toBe(
      './api/params/getUserParams',
    );
  });

  it('should respect naming convention', () => {
    const regularSchemas = [createSchemaWithImports('User', ['GetUserParams'])];
    const operationSchemaNames = new Set(['GetUserParams']);

    fixRegularSchemaImports(
      regularSchemas,
      operationSchemaNames,
      './models',
      './models/operations',
      NamingConvention.PASCAL_CASE,
      '.ts',
    );

    expect(regularSchemas[0].imports[0].importPath).toBe(
      './operations/GetUserParams',
    );
  });

  it('should not modify imports that are not operation schemas', () => {
    const regularSchemas = [
      createSchemaWithImports('User', ['Profile', 'Settings']),
    ];
    const operationSchemaNames = new Set(['GetUserParams']);

    fixRegularSchemaImports(
      regularSchemas,
      operationSchemaNames,
      './models',
      './models/operations',
      NamingConvention.CAMEL_CASE,
      '.ts',
    );

    expect(regularSchemas[0].imports).toEqual([
      { name: 'Profile' },
      { name: 'Settings' },
    ]);
  });

  it('should handle multiple schemas with multiple imports', () => {
    const regularSchemas = [
      createSchemaWithImports('ExecutionRequest', [
        'Context',
        'ExecutionRequestParams',
      ]),
      createSchemaWithImports('BatchRequest', ['User', 'BatchRequestBody']),
    ];
    const operationSchemaNames = new Set([
      'ExecutionRequestParams',
      'BatchRequestBody',
    ]);

    fixRegularSchemaImports(
      regularSchemas,
      operationSchemaNames,
      './models',
      './models/operations',
      NamingConvention.CAMEL_CASE,
      '.ts',
    );

    expect(regularSchemas[0].imports).toEqual([
      { name: 'Context' },
      {
        name: 'ExecutionRequestParams',
        importPath: './operations/executionRequestParams',
      },
    ]);
    expect(regularSchemas[1].imports).toEqual([
      { name: 'User' },
      { name: 'BatchRequestBody', importPath: './operations/batchRequestBody' },
    ]);
  });

  it('should include custom file extension in import path', () => {
    const regularSchemas = [createSchemaWithImports('User', ['GetUserParams'])];
    const operationSchemaNames = new Set(['GetUserParams']);

    fixRegularSchemaImports(
      regularSchemas,
      operationSchemaNames,
      './models',
      './models/operations',
      NamingConvention.CAMEL_CASE,
      '.gen.ts',
    );

    expect(regularSchemas[0].imports[0].importPath).toBe(
      './operations/getUserParams.gen',
    );
  });

  it('should include non-.ts file extension in import path', () => {
    const regularSchemas = [createSchemaWithImports('User', ['GetUserParams'])];
    const operationSchemaNames = new Set(['GetUserParams']);

    fixRegularSchemaImports(
      regularSchemas,
      operationSchemaNames,
      './models',
      './models/operations',
      NamingConvention.CAMEL_CASE,
      '.mjs',
    );

    expect(regularSchemas[0].imports[0].importPath).toBe(
      './operations/getUserParams.mjs',
    );
  });
});

describe('writeSchemas indexFiles', () => {
  it('merges index exports across projects that share a schema path (#2842)', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-schema-index-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');

    try {
      await writeSchemas({
        schemaPath,
        schemas: [
          createMockSchema('CreateUserRequest'),
          createMockSchema('CreateUserResponse'),
        ],
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// command api',
        indexFiles: true,
      });

      await writeSchemas({
        schemaPath,
        schemas: [
          createMockSchema('UserDto'),
          createMockSchema('UserListResponse'),
        ],
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// query api',
        indexFiles: true,
      });

      const indexPath = path.join(schemaPath, 'index.ts');
      const content = await fs.promises.readFile(indexPath, 'utf8');

      const exportLines = content
        .split('\n')
        .filter((line) => line.startsWith('export * from'));
      expect(exportLines).toEqual([
        "export * from './createUserRequest';",
        "export * from './createUserResponse';",
        "export * from './userDto';",
        "export * from './userListResponse';",
      ]);
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('does not duplicate exports when the same schema name is written multiple times', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-schema-index-dup-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');

    try {
      await writeSchemas({
        schemaPath,
        schemas: [createMockSchema('UserDto')],
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// first run',
        indexFiles: true,
      });

      await writeSchemas({
        schemaPath,
        schemas: [createMockSchema('UserDto')],
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// second run',
        indexFiles: true,
      });

      const indexPath = path.join(schemaPath, 'index.ts');
      const content = await fs.promises.readFile(indexPath, 'utf8');

      const matches = content.match(/export \* from '.\/userDto';/g) ?? [];
      expect(matches).toHaveLength(1);
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('emits .js import suffixes when tsconfig module is NodeNext', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-schema-nodenext-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');

    try {
      await writeSchemas({
        schemaPath,
        schemas: [
          createMockSchema('Pet'),
          {
            name: 'Owner',
            model: 'export type Owner = { pet: Pet };',
            imports: [{ name: 'Pet' }],
            schema: {},
          },
        ],
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// nodenext',
        indexFiles: true,
        tsconfig: { compilerOptions: { module: 'NodeNext' } },
      });

      const ownerContent = await fs.promises.readFile(
        path.join(schemaPath, 'owner.ts'),
        'utf8',
      );
      expect(ownerContent).toContain("from './pet.js';");

      const indexContent = await fs.promises.readFile(
        path.join(schemaPath, 'index.ts'),
        'utf8',
      );
      expect(indexContent).toContain("export * from './pet.js';");
      expect(indexContent).toContain("export * from './owner.js';");
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps the .ts file extension on imports when allowImportingTsExtensions is true', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-schema-allow-ts-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');

    try {
      await writeSchemas({
        schemaPath,
        schemas: [
          createMockSchema('Pet'),
          {
            name: 'Owner',
            model: 'export type Owner = { pet: Pet };',
            imports: [{ name: 'Pet' }],
            schema: {},
          },
        ],
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.gen.ts',
        header: '// allowImportingTsExtensions',
        indexFiles: true,
        tsconfig: {
          compilerOptions: {
            module: 'NodeNext',
            allowImportingTsExtensions: true,
          },
        },
      });

      const ownerContent = await fs.promises.readFile(
        path.join(schemaPath, 'owner.gen.ts'),
        'utf8',
      );
      expect(ownerContent).toContain("from './pet.gen.ts';");
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('normalizes imports to schema name canonical file when importPath is stale', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-schema-import-normalize-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');

    try {
      await writeSchemas({
        schemaPath,
        schemas: [
          createMockSchema('NotFound'),
          createMockSchema('NotFoundResponse'),
          {
            name: 'PetsApi',
            model: 'export type PetsApi = NotFoundResponse;',
            imports: [{ name: 'NotFoundResponse', importPath: './notFound' }],
            schema: {},
          },
        ],
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// command api',
        indexFiles: false,
      });

      const petsApiPath = path.join(schemaPath, 'petsApi.ts');
      const content = await fs.promises.readFile(petsApiPath, 'utf8');

      expect(content).toContain("from './notFoundResponse';");
      expect(content).not.toContain("from './notFound';");
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('writeRoutedSchemas', () => {
  it('writes route files, route barrels, root barrel, and cross-route imports', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-routed-schemas-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');
    const schemas: GeneratorSchema[] = [
      {
        name: 'UserStatus',
        kind: 'enum',
        model: "export const UserStatus = { Active: 'active' } as const;",
        imports: [],
      },
      {
        name: 'User',
        kind: 'schema',
        model: 'export type User = { status: UserStatus };',
        imports: [{ name: 'UserStatus', schemaName: 'UserStatusSchema' }],
      },
    ];
    const plan = createSchemaOutputPlan({
      basePath: schemaPath,
      schemas,
      routes: { default: 'models', enum: 'types' },
      namingConvention: NamingConvention.CAMEL_CASE,
      fileExtension: '.ts',
      indexFiles: true,
    });

    try {
      await writeRoutedSchemas({
        plan,
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// routed',
        indexFiles: true,
      });

      expect(fs.existsSync(path.join(schemaPath, 'models/user.ts'))).toBe(true);
      expect(fs.existsSync(path.join(schemaPath, 'types/userStatus.ts'))).toBe(
        true,
      );
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/user.ts'),
          'utf8',
        ),
      ).toContain("from '../types/userStatus';");
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/index.ts'),
          'utf8',
        ),
      ).toContain("export * from './user';");
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'types/index.ts'),
          'utf8',
        ),
      ).toContain("export * from './userStatus';");
      expect(
        await fs.promises.readFile(path.join(schemaPath, 'index.ts'), 'utf8'),
      ).toBe(
        "// routed\nexport * from './models';\nexport * from './types';\n",
      );
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('writes colliding acronym schemas to distinct files and resolves aliases', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-routed-collision-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');
    const schemas: GeneratorSchema[] = [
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
      {
        name: 'AccountDTO',
        kind: 'schema',
        model: 'export type AccountDTO = string;',
        imports: [],
        schema: { type: 'string' },
      },
      {
        name: 'AccountDto',
        kind: 'schema',
        model: 'export type AccountDto = string;',
        imports: [],
        schema: { type: 'string' },
      },
      {
        name: 'Wrapper',
        kind: 'schema',
        model:
          'export type Wrapper = { a: UserDTO; b: UserDto; c: AccountDto };',
        imports: [
          { name: 'UserDTO' },
          { name: 'UserDto' },
          { name: 'AccountDto' },
        ],
        schema: { type: 'object' },
      },
    ];
    const plan = createSchemaOutputPlan({
      basePath: schemaPath,
      schemas,
      routes: { default: 'models' },
      namingConvention: NamingConvention.KEBAB_CASE,
      fileExtension: '.ts',
      indexFiles: true,
    });

    try {
      await writeRoutedSchemas({
        plan,
        target: 'src/api',
        namingConvention: NamingConvention.KEBAB_CASE,
        fileExtension: '.ts',
        header: '// routed',
        indexFiles: true,
      });

      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/user-dto.ts'),
          'utf8',
        ),
      ).toContain('export type UserDTO');
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/user-dto-2.ts'),
          'utf8',
        ),
      ).toContain('export type UserDto');
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/account-dto.ts'),
          'utf8',
        ),
      ).toContain('export type AccountDto = AccountDTO;');
      const wrapper = await fs.promises.readFile(
        path.join(schemaPath, 'models/wrapper.ts'),
        'utf8',
      );
      expect(wrapper).toContain("from './user-dto';");
      expect(wrapper).toContain("from './user-dto-2';");
      expect(wrapper).toContain('AccountDto');
      expect(wrapper).toContain("from './account-dto';");
      const index = await fs.promises.readFile(
        path.join(schemaPath, 'models/index.ts'),
        'utf8',
      );
      expect(index).toContain("export * from './user-dto';");
      expect(index).toContain("export * from './user-dto-2';");
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps colliding acronym schemas through generation and routed output', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-generated-collision-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');
    const componentSchemas = {
      UserDTO: {
        type: 'object',
        properties: { id: { type: 'string' } },
      },
      UserDto: {
        type: 'object',
        properties: { id: { type: 'number' } },
      },
    } as const;
    const context = createTestContextSpec({
      spec: { components: { schemas: componentSchemas } },
      output: { namingConvention: NamingConvention.KEBAB_CASE },
    });
    const schemas = generateSchemasDefinition(componentSchemas, context, '');
    const plan = createSchemaOutputPlan({
      basePath: schemaPath,
      schemas,
      routes: { default: 'models' },
      namingConvention: NamingConvention.KEBAB_CASE,
      fileExtension: '.ts',
      indexFiles: true,
    });

    try {
      await writeRoutedSchemas({
        plan,
        target: 'src/api',
        namingConvention: NamingConvention.KEBAB_CASE,
        fileExtension: '.ts',
        header: '// routed',
        indexFiles: true,
      });

      expect(schemas.map((schema) => schema.name).sort()).toEqual([
        'UserDTO',
        'UserDto',
      ]);
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/user-dto.ts'),
          'utf8',
        ),
      ).toContain('export interface UserDTO');
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/user-dto-2.ts'),
          'utf8',
        ),
      ).toContain('export interface UserDto');
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('preserves direct route-root schemas alongside child scope barrels', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-routed-root-schema-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');
    const plan = createSchemaOutputPlan({
      basePath: schemaPath,
      schemas: [
        {
          name: 'DirectSchema',
          kind: 'schema',
          model: 'export type DirectSchema = string;',
          imports: [],
        },
        {
          name: 'ChildSchema',
          kind: 'schema',
          model: 'export type ChildSchema = number;',
          imports: [],
        },
      ],
      routes: { default: 'models' },
      namingConvention: NamingConvention.CAMEL_CASE,
      fileExtension: '.ts',
      indexFiles: true,
      schemaTagMap: new Map([
        ['DirectSchema', ''],
        ['ChildSchema', 'pets'],
      ]),
    });

    try {
      await writeRoutedSchemas({
        plan,
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// routed root schema',
        indexFiles: true,
      });

      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/index.ts'),
          'utf8',
        ),
      ).toBe(
        "// routed root schema\nexport * from './directSchema';\nexport * from './pets/index';\n",
      );
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/pets/index.ts'),
          'utf8',
        ),
      ).toContain("export * from './childSchema';");
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/index.ts'),
          'utf8',
        ),
      ).not.toContain('.//index');
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('normalizes preserved route barrel exports to Unix separators', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-routed-existing-export-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');
    const routeIndexPath = path.join(schemaPath, 'models/index.ts');
    const plan = createSchemaOutputPlan({
      basePath: schemaPath,
      schemas: [
        {
          name: 'ChildSchema',
          kind: 'schema',
          model: 'export type ChildSchema = number;',
          imports: [],
        },
      ],
      routes: { default: 'models' },
      namingConvention: NamingConvention.CAMEL_CASE,
      fileExtension: '.ts',
      indexFiles: true,
      schemaTagMap: new Map([['ChildSchema', 'pets']]),
    });

    try {
      await outputFile(
        routeIndexPath,
        ['// routed', "export * from '.\\legacy\\index';", ''].join('\n'),
      );

      await writeRoutedSchemas({
        plan,
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// routed',
        indexFiles: true,
      });

      expect(await fs.promises.readFile(routeIndexPath, 'utf8')).toBe(
        "// routed\nexport * from './legacy/index';\nexport * from './pets/index';\n",
      );
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('keeps NodeNext extensions on cross-route imports', () => {
    const plan = createSchemaOutputPlan({
      basePath: '/tmp/orval-routed-schemas/schemas',
      schemas: [
        {
          name: 'Status',
          kind: 'enum',
          model: 'export type Status = string;',
          imports: [],
        },
        {
          name: 'Pet',
          kind: 'schema',
          model: 'export type Pet = { status: Status };',
          imports: [{ name: 'Status' }],
        },
      ],
      routes: { default: 'models', enum: 'types' },
      namingConvention: NamingConvention.CAMEL_CASE,
      fileExtension: '.ts',
      indexFiles: false,
      tsconfig: { compilerOptions: { moduleResolution: 'NodeNext' } },
    });

    expect(plan.importPathFor('Pet', 'Status')).toBe('../types/status.js');
  });

  it('writes NodeNext extensions for routed indexFiles barrels', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-routed-schemas-nodenext-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');
    const plan = createSchemaOutputPlan({
      basePath: schemaPath,
      schemas: [
        {
          name: 'Status',
          kind: 'enum',
          model: 'export type Status = string;',
          imports: [],
        },
        {
          name: 'Pet',
          kind: 'schema',
          model: 'export type Pet = { status: Status };',
          imports: [{ name: 'Status' }],
        },
      ],
      routes: { default: 'models', enum: 'types' },
      namingConvention: NamingConvention.CAMEL_CASE,
      fileExtension: '.ts',
      indexFiles: true,
      tsconfig: { compilerOptions: { module: 'NodeNext' } },
    });

    try {
      await writeRoutedSchemas({
        plan,
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// routed nodenext',
        indexFiles: true,
        tsconfig: { compilerOptions: { module: 'NodeNext' } },
      });

      expect(
        await fs.promises.readFile(path.join(schemaPath, 'index.ts'), 'utf8'),
      ).toBe(
        "// routed nodenext\nexport * from './models/index.js';\nexport * from './types/index.js';\n",
      );
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('writes NodeNext extensions for tag-routed indexFiles barrels', async () => {
    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'orval-routed-tag-schemas-nodenext-'),
    );
    const schemaPath = path.join(tempDir, 'schemas');
    const tsconfig = { compilerOptions: { module: 'NodeNext' as const } };
    const plan = createSchemaOutputPlan({
      basePath: schemaPath,
      schemas: [
        {
          name: 'Status',
          kind: 'enum',
          model: 'export type Status = string;',
          imports: [],
        },
        {
          name: 'Pet',
          kind: 'schema',
          model: 'export type Pet = { status: Status };',
          imports: [{ name: 'Status' }],
        },
      ],
      routes: { default: 'models', enum: 'types' },
      namingConvention: NamingConvention.CAMEL_CASE,
      fileExtension: '.ts',
      indexFiles: true,
      tsconfig,
      schemaTagMap: new Map([
        ['Status', 'pets'],
        ['Pet', 'pets'],
      ]),
    });

    try {
      await writeRoutedSchemas({
        plan,
        target: 'src/api',
        namingConvention: NamingConvention.CAMEL_CASE,
        fileExtension: '.ts',
        header: '// routed tag nodenext',
        indexFiles: true,
        tsconfig,
      });

      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'models/index.ts'),
          'utf8',
        ),
      ).toBe("// routed tag nodenext\nexport * from './pets/index.js';\n");
      expect(
        await fs.promises.readFile(
          path.join(schemaPath, 'types/index.ts'),
          'utf8',
        ),
      ).toBe("// routed tag nodenext\nexport * from './pets/index.js';\n");
      expect(
        await fs.promises.readFile(path.join(schemaPath, 'index.ts'), 'utf8'),
      ).toBe(
        "// routed tag nodenext\nexport * from './models/index.js';\nexport * from './types/index.js';\n",
      );
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });
});
