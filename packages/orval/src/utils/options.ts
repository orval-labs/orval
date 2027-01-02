import { existsSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import nodePath from 'node:path';
import { styleText } from 'node:util';

import {
  type AngularBaseUrlOptions,
  type AngularHttpResourceOptions,
  type AngularOptions,
  type EffectOptions,
  type FormatTypeImport,
  type FormatTypeMap,
  type ValibotOptions,
  FormDataArrayHandling,
  type FakerMockOptions,
  FETCH_HTTP_CLIENTS,
  type GlobalMockOptions,
  getFileInfo,
  getHttpClientOptions,
  getSchemaLibrary,
  getTagKey,
  type FetchOptions,
  type GlobalOptions,
  type HonoOptions,
  type Hook,
  type HookFunction,
  type HookOption,
  type HooksOptions,
  type InputOptions,
  type OpenApiDocument,
  isBoolean,
  isFetchBasedHttpClient,
  isFunction,
  isNullish,
  isObject,
  isString,
  isUrl,
  type JsDocOptions,
  type McpOptions,
  type McpHandlerOptions,
  type ModelTypeChecksOptions,
  type McpServerOptions,
  type OperationManifestOptions,
  type Mutator,
  NamingConvention,
  type NormalizedAngularHttpResourceOptions,
  type NormalizedEffectOptions,
  type NormalizedValibotOptions,
  type UnsupportedSchemaMode,
  type NormalizedFactoryMethodsOptions,
  type NormalizedFormatTypeMap,
  type NormalizedModelTypeChecksOptions,
  type NormalizedHonoOptions,
  type NormalizedHookOptions,
  type NormalizedJsDocOptions,
  type NormalizedMcpOptions,
  type NormalizedOperationManifestOptions,
  type NormalizedContentMapperOptions,
  type EnumGeneration,
  type NormalizedMcpHandlerOptions,
  type NormalizedMcpServerOptions,
  type NormalizedMocksConfig,
  type NormalizedMutator,
  type NormalizedOperationOptions,
  type NormalizedOptions,
  type NormalizedOverrideOutput,
  type NormalizedOutputOptions,
  type NormalizedQueryOptions,
  type NormalizedSchemaOptions,
  normalizeAngularRuntimeValidation,
  normalizeRuntimeValidation,
  type OperationHonoOptions,
  type OperationOptions,
  operationZodOverrideKeys,
  type OperationZodOverrideKey,
  type OptionsExport,
  OutputClient,
  OutputHttpClient,
  OutputMockType,
  OutputMode,
  pathWithoutExtension,
  type OverrideOutput,
  pascal,
  PropertySortOrder,
  type QueryOptions,
  RefComponentSuffix,
  type SchemaGenerationType,
  type SchemaOptions,
  upath,
  type ZodOptions,
} from '@orval/core';

import pkg from '../../package.json';
import { logger } from '../logger';
import { fetchFollowingRedirects } from './fetch';
import { loadPackageJson } from './package-json';
import {
  createTsconfigPathsResolver,
  loadTsconfig,
  type TsconfigPathsResolver,
} from './tsconfig';

/** Validates `override.formatType` and normalizes its entries and imports. */
export function normalizeFormatType(
  formatTypeConfig: FormatTypeMap | undefined,
): NormalizedFormatTypeMap | undefined {
  if (!formatTypeConfig) return undefined;

  const normalizeImport = (imp: FormatTypeImport | undefined) =>
    imp
      ? { name: imp.name, importPath: imp.importPath, default: imp.default }
      : undefined;

  const normalized: NormalizedFormatTypeMap = {};
  for (const [format, config] of Object.entries(formatTypeConfig)) {
    if (!config?.type) {
      throw new Error(`override.formatType.${format}.type is required`);
    }
    if (config.zod?.codec && config.zod.transform) {
      throw new Error(
        `override.formatType.${format}.zod: codec and transform are mutually exclusive`,
      );
    }
    if (config.effect && !config.effect.schema) {
      throw new Error(
        `override.formatType.${format}.effect.schema is required`,
      );
    }
    if (
      config.factoryDefault !== undefined &&
      typeof config.factoryDefault !== 'string'
    ) {
      throw new Error(
        `override.formatType.${format}.factoryDefault must be a string`,
      );
    }
    // A defined property keeps a `__proto__` format as an own entry.
    Object.defineProperty(normalized, format, {
      enumerable: true,
      value: {
        type: config.type,
        import: normalizeImport(config.import),
        decode: config.decode,
        decodeImport: normalizeImport(config.decodeImport),
        encode: config.encode,
        encodeImport: normalizeImport(config.encodeImport),
        zod: config.zod
          ? {
              transform: config.zod.transform,
              transformImport: normalizeImport(config.zod.transformImport),
              codec: config.zod.codec,
              codecImport: normalizeImport(config.zod.codecImport),
            }
          : undefined,
        effect: config.effect
          ? {
              schema: config.effect.schema,
              schemaImport: normalizeImport(config.effect.schemaImport),
            }
          : undefined,
        mock: config.mock,
        mockImport: normalizeImport(config.mockImport),
        factoryDefault: config.factoryDefault,
      },
    });
  }
  return normalized;
}

const INPUT_TARGET_FETCH_TIMEOUT_MS = 10_000;

// Defaults are only required while normalizing a configured mock output.
// Caching the promise also coalesces the MSW and Faker default lookups.
let mockModuleCache: Promise<typeof import('@orval/mock')> | undefined;

const getDefaultMockOptionsForType = async (type: OutputMockType) =>
  (
    await (mockModuleCache ??= import('@orval/mock'))
  ).getDefaultMockOptionsForType(type);

function createFormData(
  workspace: string,
  formData: OverrideOutput['formData'],
  resolveTsconfigPath?: TsconfigPathsResolver,
): NormalizedOverrideOutput['formData'] {
  const defaultArrayHandling = FormDataArrayHandling.SERIALIZE;
  if (formData === undefined)
    return { disabled: false, arrayHandling: defaultArrayHandling };
  if (isBoolean(formData))
    return { disabled: !formData, arrayHandling: defaultArrayHandling };
  if (isString(formData))
    return {
      disabled: false,
      mutator: normalizeMutator(workspace, formData, resolveTsconfigPath),
      arrayHandling: defaultArrayHandling,
    };
  if ('mutator' in formData || 'arrayHandling' in formData)
    return {
      disabled: false,
      mutator: normalizeMutator(
        workspace,
        formData.mutator,
        resolveTsconfigPath,
      ),
      arrayHandling: formData.arrayHandling ?? defaultArrayHandling,
    };
  return {
    disabled: false,
    mutator: normalizeMutator(workspace, formData, resolveTsconfigPath),
    arrayHandling: defaultArrayHandling,
  };
}

/** Extensions that mean a value names a source file rather than a directory. */
const SOURCE_FILE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

/** True when a path names a source file rather than a directory. */
export function namesAFile(path: string): boolean {
  return SOURCE_FILE_EXTENSIONS.has(nodePath.extname(path).toLowerCase());
}

/**
 * Reject a schemas path that names a source file.
 *
 * The path is always a directory — orval writes one file per schema into it,
 * plus a barrel. A filename was accepted silently and produced a *directory*
 * with that name, so `./model/example.zod.ts` became a folder called
 * `example.zod.ts` holding the split files: the shape a user asking for
 * single-file output would least expect (#4042).
 *
 * `schemas.mode: 'single'` is the exception: there the path may name the
 * schema module itself.
 */
function assertSchemasPathIsDirectory(path: string, option: string): void {
  if (!namesAFile(path)) {
    return;
  }

  throw new Error(
    styleText(
      'red',
      `\`${option}\` is a directory, but "${path}" names a file. Orval writes one file per schema into that directory, so a filename would become a directory with that name.\nPass the directory instead (e.g. \`${option}: './model'\`), or omit \`schemas\` to generate them alongside the target.`,
    ),
  );
}

/** `mock.fixtures` answers from the faker factories through the faker mock index. */
function validateMockFixtures(output: NormalizedOutputOptions): void {
  if (!output.mock.fixtures) return;
  const hasFaker = output.mock.generators.some(
    (g) => !isFunction(g) && g.type === OutputMockType.FAKER,
  );
  if (!hasFaker || !output.mock.indexMockFiles || output.mock.inline) {
    throw new Error(
      styleText(
        'red',
        '`mock.fixtures` requires a faker generator in `mock.generators` and `mock.indexMockFiles: true`, with `mock.inline` off.',
      ),
    );
  }
}

/**
 * Normalizes `output.operationManifest`: off when unset or `false`, types on
 * by default, and `path` resolved against the workspace.
 */
function normalizeOperationManifestOption(
  operationManifest: boolean | OperationManifestOptions | undefined,
  workspace: string,
): NormalizedOperationManifestOptions | undefined {
  if (!operationManifest) return undefined;
  if (operationManifest === true) return { types: true };
  return {
    path: operationManifest.path
      ? normalizePath(operationManifest.path, workspace)
      : undefined,
    types: operationManifest.types ?? true,
    ...(operationManifest.responsesByStatus && { responsesByStatus: true }),
    ...(operationManifest.requestHeaders && { requestHeaders: true }),
  };
}

function normalizeSchemasOption(
  schemas: string | SchemaOptions | false | undefined,
  workspace: string,
): string | NormalizedSchemaOptions | undefined {
  if (!schemas) {
    return undefined;
  }

  if (isString(schemas)) {
    assertSchemasPathIsDirectory(schemas, 'schemas');
    return normalizePath(schemas, workspace);
  }

  if (!isString(schemas.path) || schemas.path.trim() === '') {
    throw new Error(
      styleText(
        'red',
        `\`schemas.path\` is required when \`schemas\` is an object (e.g. \`schemas: { path: './model', type: 'zod' }\`). To generate schemas alongside the target instead, omit \`schemas\` or set \`schemas: false\`.`,
      ),
    );
  }

  validateModuleSchemas(schemas);

  if (
    schemas.mode !== undefined &&
    schemas.mode !== 'split' &&
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    schemas.mode !== 'single'
  ) {
    throw new Error('schemas.mode must be "split" or "single".');
  }
  if (schemas.mode === 'single') {
    if (schemas.splitByTags || schemas.routes) {
      throw new Error(
        'schemas.mode "single" cannot be combined with schemas.splitByTags or schemas.routes.',
      );
    }
  }

  // All Valibot or Effect schemas share one module, so cycles between them can
  // resolve.
  const mode = isModuleSchemaType(schemas.type) ? 'single' : schemas.mode;

  if (mode !== 'single') {
    assertSchemasPathIsDirectory(schemas.path, 'schemas.path');
  }
  validatePackageSpecifier(schemas.importPath, 'schemas.importPath');

  const routes = schemas.routes
    ? normalizeSchemaRoutes(schemas.routes)
    : undefined;

  return {
    path: normalizePath(schemas.path, workspace),
    type: schemas.type ?? 'typescript',
    importPath: schemas.importPath,
    splitByTags: schemas.splitByTags ?? false,
    ...(mode === undefined ? {} : { mode }),
    routes,
  };
}

// The schema types written as one module of Standard Schema validators.
const MODULE_SCHEMA_TYPES = ['valibot', 'effect'] as const;

function isModuleSchemaType(
  type: SchemaGenerationType | undefined,
): type is (typeof MODULE_SCHEMA_TYPES)[number] {
  return MODULE_SCHEMA_TYPES.some((moduleType) => moduleType === type);
}

/** Rejects the schema layouts `schemas.type: 'valibot' | 'effect'` cannot generate. */
function validateModuleSchemas(schemas: SchemaOptions): void {
  const { type } = schemas;
  if (!isModuleSchemaType(type)) return;
  if (schemas.mode === 'split') {
    throw new Error(
      `schemas.mode "split" cannot be used with schemas.type "${type}": all ${pascal(type)} schemas are written to one module, because references between separate files break on cycles.`,
    );
  }
  if (schemas.routes) {
    throw new Error(
      `schemas.routes cannot be used with schemas.type "${type}".`,
    );
  }
  if (schemas.splitByTags) {
    throw new Error(
      `schemas.splitByTags cannot be used with schemas.type "${type}".`,
    );
  }
}

/** Normalizes the configured default and enum schema routes. */
function normalizeSchemaRoutes(
  routes: NonNullable<SchemaOptions['routes']>,
): NonNullable<NormalizedSchemaOptions['routes']> {
  if (!isString(routes.default)) {
    throw new Error(
      styleText(
        'red',
        '`schemas.routes.default` is required when `schemas.routes` is configured.',
      ),
    );
  }

  const normalized = {
    default: validateSchemaRoute(routes.default, 'schemas.routes.default'),
    ...(routes.enum !== undefined
      ? { enum: validateSchemaRoute(routes.enum, 'schemas.routes.enum') }
      : {}),
  };

  if (
    normalized.enum &&
    normalized.enum.toLowerCase() === normalized.default.toLowerCase()
  ) {
    throw new Error(
      styleText(
        'red',
        '`schemas.routes.default` and `schemas.routes.enum` must be different directories.',
      ),
    );
  }

  return normalized;
}

/** Validates and normalizes one schema route relative to `schemas.path`. */
function validateSchemaRoute(value: string, fieldName: string): string {
  const route = value.trim();
  const portableRoute = route.replaceAll('\\', '/');
  const isWindowsAbsolute = /^[A-Za-z]:\//.test(portableRoute);
  const isUncAbsolute = portableRoute.startsWith('//');
  const segments = portableRoute
    .split('/')
    .filter(Boolean)
    .filter((segment) => segment !== '.');

  if (
    route === '' ||
    nodePath.isAbsolute(route) ||
    isWindowsAbsolute ||
    isUncAbsolute ||
    segments.length === 0 ||
    segments.includes('..')
  ) {
    throw new Error(
      styleText(
        'red',
        `\`${fieldName}\` must be a relative directory under \`schemas.path\`.`,
      ),
    );
  }

  return upath.joinSafe(...segments);
}

const SCHEMA_WRITING_CLIENTS: ReadonlySet<string> = new Set([
  OutputClient.ZOD,
  OutputClient.EFFECT,
  OutputClient.VALIBOT,
  OutputClient.HONO,
  OutputClient.MCP,
]);

// The clients that write their reusable component schemas next to the operations.
const REUSABLE_SCHEMA_CLIENTS = [
  { client: OutputClient.VALIBOT, library: 'valibot', label: 'Valibot' },
  { client: OutputClient.EFFECT, library: 'effect', label: 'Effect' },
] as const;

// The clients whose reusable component schemas `modelTypeChecks` can check.
const MODEL_TYPE_CHECK_CLIENTS = [
  { client: OutputClient.VALIBOT, library: 'valibot' },
  { client: OutputClient.ZOD, library: 'zod' },
] as const;

interface ModelOnlyOption {
  option: string;
  /** The libraries whose schemas cannot follow the models. */
  libraries: readonly (typeof MODEL_TYPE_CHECK_CLIENTS)[number]['library'][];
  isSet: (override: NormalizedOutputOptions['override']) => boolean;
  /** How the models differ, which the schemas cannot follow. */
  difference: string;
}

// Options that shape the models in a way the schemas have no counterpart for,
// so no pair of a model and a schema would agree.
const MODEL_ONLY_OPTIONS: readonly ModelOnlyOption[] = [
  {
    option: 'override.useBrandedTypes: true',
    libraries: ['valibot', 'zod'],
    isSet: ({ useBrandedTypes }) => useBrandedTypes === true,
    difference: 'the models brand primitive component schemas',
  },
  {
    option: 'override.useNullForOptional: true',
    libraries: ['valibot', 'zod'],
    isSet: ({ useNullForOptional }) => useNullForOptional === true,
    difference: 'the models type an optional property as `T | null`',
  },
  {
    option: "override.enumGenerationType: 'enum'",
    libraries: ['valibot', 'zod'],
    isSet: ({ enumGenerationType }) => enumGenerationType === 'enum',
    difference:
      'the models declare an enum as a TypeScript `enum`, which a string literal is not assignable to',
  },
  {
    option: 'override.namingConvention.properties',
    // Zod renames the keys of its output as the models do.
    libraries: ['valibot'],
    isSet: ({ namingConvention }) => namingConvention.properties !== undefined,
    difference: 'the models rename the properties',
  },
];

/**
 * Rejects the outputs `override.modelTypeChecks` has nothing to check in, and
 * warns when the tsconfig makes the checks fail.
 */
async function validateModelTypeChecks(
  output: NormalizedOutputOptions,
): Promise<void> {
  if (!output.override.modelTypeChecks) return;
  const checked = MODEL_TYPE_CHECK_CLIENTS.find(
    ({ client }) => client === output.client,
  );
  if (!checked) {
    throw new Error(
      `\`override.modelTypeChecks\` requires ${MODEL_TYPE_CHECK_CLIENTS.map(({ client }) => `\`client: '${client}'\``).join(' or ')}.`,
    );
  }
  const { library } = checked;
  if (!output.override[library].generateReusableSchemas) {
    throw new Error(
      `\`override.modelTypeChecks\` requires \`override.${library}.generateReusableSchemas\`: only a component schema has a model to check against.`,
    );
  }
  const modelOnly = MODEL_ONLY_OPTIONS.filter(
    ({ libraries, isSet }) =>
      libraries.includes(library) && isSet(output.override),
  );
  if (modelOnly.length > 0) {
    throw new Error(
      `\`override.modelTypeChecks\` cannot be combined with ${modelOnly.map(({ option, difference }) => `\`${option}\` (${difference})`).join('; ')}: the schemas cannot match such models.`,
    );
  }
  // Reusable Valibot schemas already reject `output.schemas`, and Zod keeps
  // them next to the operations only without it.
  if (output.schemas) {
    throw new Error(
      '`override.modelTypeChecks` cannot be combined with `output.schemas`: the checks are written next to the reusable schemas, which `output.schemas` moves into files of their own.',
    );
  }
  // The models have no `exactOptionalPropertyTypes` form of their own: under
  // the flag, `a?: T` means the key is absent or `T`, which only schemas
  // generated with `exactOptional` output.
  if (output.tsconfig?.compilerOptions?.exactOptionalPropertyTypes) {
    const zod = library === 'zod' ? await import('@orval/zod') : undefined;
    // Zod 3 has no `exactOptional`, so its optional keys stay `T | undefined`,
    // and Zod 4 gained the method in 4.3.0.
    if (
      zod &&
      !zod.resolveIsZodV4(output.override.zod.version, output.packageJson)
    ) {
      logger.warn(
        'The tsconfig sets `exactOptionalPropertyTypes`, and Zod 3 has no `exactOptional` output, so the checks of every optional property fail. Use Zod 4.3 or later, or turn the flag off.',
      );
    } else if (
      zod &&
      output.override.zod.exactOptional &&
      zod.lacksZodExactOptional(output.packageJson)
    ) {
      logger.warn(
        'The tsconfig sets `exactOptionalPropertyTypes`, and `override.zod.exactOptional` needs Zod 4.3 or later, so the generated schemas do not compile with an earlier Zod. Upgrade Zod to 4.3 or later, or set `override.zod.exactOptional` to `false` and turn the flag off.',
      );
    } else if (!output.override[library].exactOptional) {
      logger.warn(
        `The tsconfig sets \`exactOptionalPropertyTypes\`, so the checks of every optional property fail unless \`override.${library}.exactOptional\` is \`true\`${library === 'zod' ? ' (Zod 4.3 or later)' : ''}.`,
      );
    }
  }
}

/** Rejects schema-routing combinations that are unsupported by generation. */
async function validateSchemaRoutes(
  output: NormalizedOutputOptions,
): Promise<void> {
  const schemas = output.schemas;
  for (const { client, library, label } of REUSABLE_SCHEMA_CLIENTS) {
    if (!output.override[library].generateReusableSchemas) continue;
    if (isFunction(output.client)) {
      throw new Error(
        `\`override.${library}.generateReusableSchemas\` requires \`client: '${library}'\`: the component constants are not written for a custom client.`,
      );
    }
    if (output.client === client && schemas) {
      throw new Error(
        `\`override.${library}.generateReusableSchemas\` cannot be combined with \`output.schemas\`: the reusable ${label} schemas are written next to the operations.`,
      );
    }
  }
  await validateModelTypeChecks(output);
  if (!schemas || isString(schemas)) return;
  const { type } = schemas;
  if (
    isModuleSchemaType(type) &&
    isString(output.client) &&
    SCHEMA_WRITING_CLIENTS.has(output.client)
  ) {
    throw new Error(
      `schemas.type "${type}" cannot be used with client "${output.client}", which generates its own schemas or needs Zod ones.`,
    );
  }
  if (isModuleSchemaType(type)) {
    // These schemas keep the wire keys, strings and numbers, while client
    // code would use the renamed keys and the mapped types.
    if (output.override.namingConvention.properties) {
      throw new Error(
        `\`override.namingConvention.properties\` cannot be used with schemas.type "${type}".`,
      );
    }
    if (Object.keys(output.override.formatType ?? {}).length > 0) {
      throw new Error(
        `\`override.formatType\` cannot be used with schemas.type "${type}".`,
      );
    }
    if (output.override.useBigInt) {
      throw new Error(
        `\`override.useBigInt\` cannot be used with schemas.type "${type}".`,
      );
    }
  }
  if (schemas.mode === 'single') {
    if (output.operationSchemas || output.factoryMethods) {
      throw new Error(
        `${isModuleSchemaType(type) ? `schemas.type "${type}"` : 'schemas.mode "single"'} cannot be combined with operationSchemas or factoryMethods.`,
      );
    }
    // TypeScript mocks import types from the single module (#4235); Zod,
    // Valibot and Effect single mode have not been checked with mocks yet.
    if (
      (type === 'zod' || isModuleSchemaType(type)) &&
      output.mock.generators.length > 0
    ) {
      throw new Error(
        isModuleSchemaType(type)
          ? `schemas.type "${type}" cannot be combined with mock generators.`
          : 'schemas.mode "single" cannot be combined with mock generators when schemas.type is "zod".',
      );
    }
  }
  if (!schemas.routes) return;

  if (output.operationSchemas) {
    throw new Error(
      styleText(
        'red',
        '`schemas.routes` cannot be used with `output.operationSchemas` in this release.',
      ),
    );
  }

  if (output.mock.generators.length > 0) {
    throw new Error(
      styleText(
        'red',
        '`schemas.routes` cannot be used with mock generators in this release.',
      ),
    );
  }

  if (output.factoryMethods) {
    throw new Error(
      styleText(
        'red',
        '`schemas.routes` cannot be used with `output.factoryMethods` in this release.',
      ),
    );
  }
}

const RUNTIME_VALIDATION_KEYS = ['fetch', 'query', 'angular'] as const;

/** The `override` key whose `runtimeValidation` the client reads, if any. */
function getRuntimeValidationKey(
  client: OutputClient,
  httpClient: OutputHttpClient,
): (typeof RUNTIME_VALIDATION_KEYS)[number] | undefined {
  if (client === OutputClient.FETCH) return 'fetch';
  if (client === OutputClient.ANGULAR) return 'angular';
  if (client === OutputClient.ANGULAR_QUERY) return 'query';
  return FETCH_HTTP_CLIENTS.has(client) && isFetchBasedHttpClient(httpClient)
    ? 'fetch'
    : undefined;
}

/**
 * Warns about output-level `runtimeValidation` settings that do not validate
 * responses with the client, and about ones that need Zod, Valibot or Effect
 * schemas. Per-tag and per-operation overrides are not checked.
 */
/**
 * The content mapper serves the models from one local spec file, so the input
 * must name that file.
 */
function normalizeContentMapperOption(
  input: unknown,
  normalizedTarget: NormalizedOptions['input']['target'],
  {
    client,
    mock,
    debugOutputPath,
  }: { client?: boolean; mock?: boolean; debugOutputPath?: string },
  workspace: string,
): NormalizedContentMapperOptions {
  if (Array.isArray(input)) {
    throw new Error(
      '`output.contentMapper.schemas` requires a single input file, not a list of fallbacks: the models are imported from that file.',
    );
  }
  if (!isString(normalizedTarget) || isUrl(normalizedTarget)) {
    throw new Error(
      '`output.contentMapper.schemas` requires the input to be a local spec file: the models are imported from that file.',
    );
  }
  return {
    schemas: true,
    client: client ?? false,
    mock: mock ?? false,
    specPath: normalizedTarget,
    ...(debugOutputPath
      ? { debugOutputPath: normalizePath(debugOutputPath, workspace) }
      : {}),
  };
}

// Clients that the spec cannot serve as one module.
const CONTENT_MAPPER_UNSUPPORTED_CLIENTS = new Set<string>([
  OutputClient.ANGULAR,
  OutputClient.ANGULAR_QUERY,
  OutputClient.HONO,
]);

/**
 * Rejects what `contentMapper.client` cannot serve. The client is generated
 * into the spec's module, so the settings that split it into files, such as
 * `mode`, are ignored, and only the mocks are written, unless
 * `contentMapper.mock` serves them too.
 */
function validateContentMapperClient(output: NormalizedOutputOptions): void {
  if (
    !isString(output.client) ||
    CONTENT_MAPPER_UNSUPPORTED_CLIENTS.has(output.client)
  ) {
    throw new Error(
      `\`output.contentMapper.client\` does not support ${isString(output.client) ? `the \`${output.client}\` client` : 'a custom client function'}.`,
    );
  }
  // Only the generated `server.ts` calls it, and no file is written.
  if (output.client === OutputClient.MCP && output.override.mcp.server) {
    throw new Error(
      '`override.mcp.server` cannot be combined with `output.contentMapper.client`: no server file is written to call it. Import `createMcpServer` from the spec in your own file, and pass it to your server function there.',
    );
  }
  if (output.contentMapper?.mock) {
    validateContentMapperMock(output.mock);
    return;
  }
  if (output.mock.generators.length > 0 && !output.target) {
    throw new Error(
      '`output.mock` with `output.contentMapper.client` requires `output.target`: the mocks are written beside it, while the client is not written. Set `output.contentMapper.mock` to import them from the spec instead.',
    );
  }
}

/**
 * Rejects what `contentMapper.mock` cannot serve. The mocks are part of the
 * spec's module, so the settings that place their files have no meaning.
 */
function validateContentMapperMock(mock: NormalizedMocksConfig): void {
  if (mock.generators.length === 0) {
    throw new Error(
      '`output.contentMapper.mock` requires `output.mock`: it configures the mocks to serve from the spec.',
    );
  }

  const entries = mock.generators.filter(
    (entry): entry is GlobalMockOptions => !isFunction(entry),
  );
  const faker = entries.find((entry) => entry.type === OutputMockType.FAKER);
  const conflicts = [
    (mock.path ?? entries.some((entry) => entry.path)) && '`mock.path`',
    mock.indexMockFiles && '`mock.indexMockFiles`',
    mock.fixtures && '`mock.fixtures`',
    faker?.importPath && '`importPath` of the faker generator',
    faker?.schemasPath && '`schemasPath` of the faker generator',
    faker?.schemasImportPath && '`schemasImportPath` of the faker generator',
  ].filter(isString);
  if (conflicts.length > 0) {
    throw new Error(
      `\`output.contentMapper.mock\` cannot be combined with ${conflicts.join('; ')}: the mocks are imported from the spec, and no mock file is written.`,
    );
  }
}

// Clients whose models are runtime schemas, which the spec provides only with
// `contentMapper.client`.
const RUNTIME_MODEL_CLIENTS = new Set<string>([
  OutputClient.ZOD,
  OutputClient.VALIBOT,
  OutputClient.EFFECT,
]);

/**
 * Rejects what `contentMapper.schemas` cannot serve, and checks the input
 * against the extensions of Orval's content mapper in the tsconfig.
 */
function validateContentMapper(
  output: NormalizedOutputOptions,
  enumGenerationType: EnumGeneration | undefined,
): void {
  const { contentMapper } = output;
  if (!contentMapper) return;

  const conflicts = [
    output.schemas && '`output.schemas` (the models are not written)',
    output.operationSchemas &&
      '`output.operationSchemas` (the models are not written)',
    output.factoryMethods &&
      '`output.factoryMethods` (factories are runtime values)',
    enumGenerationType &&
      enumGenerationType !== 'union' &&
      `\`override.enumGenerationType: '${enumGenerationType}'\` (it emits runtime values)`,
    !contentMapper.client &&
      isString(output.client) &&
      RUNTIME_MODEL_CLIENTS.has(output.client) &&
      `\`client: '${output.client}'\` without \`contentMapper.client\` (its models are runtime schemas)`,
  ].filter(isString);
  if (conflicts.length > 0) {
    throw new Error(
      `\`output.contentMapper.schemas\` cannot be combined with ${conflicts.join('; ')}: the models are imported as types from the spec, which has no runtime values.`,
    );
  }

  if (contentMapper.client) validateContentMapperClient(output);

  if (output.clean && output.target) {
    const targetDirectory = getFileInfo(output.target).dirname;
    if (
      !nodePath
        .relative(targetDirectory, contentMapper.specPath)
        .startsWith('..')
    ) {
      throw new Error(
        `\`output.clean\` would remove the spec \`${contentMapper.specPath}\`, which \`output.contentMapper.schemas\` imports the models from. Move the spec out of \`${targetDirectory}\` or turn \`clean\` off.`,
      );
    }
  }

  const mappers = (output.tsconfig?.contentMappers ?? []).filter(
    (mapper) => mapper.package === 'orval',
  );
  if (!output.tsconfig) return;
  if (mappers.length === 0) {
    logger.warn(
      "`output.contentMapper.schemas` imports the models from the spec, but the tsconfig registers no `contentMappers` entry with `package: 'orval'`. TypeScript cannot resolve those imports without it.",
    );
    return;
  }
  // An entry without `extensions` maps those of the package.json.
  const extensions = mappers.flatMap(
    (mapper) => mapper.extensions ?? pkg.typescript.contentMapper.extensions,
  );
  if (
    !extensions.some((extension) => contentMapper.specPath.endsWith(extension))
  ) {
    throw new Error(
      `The spec \`${contentMapper.specPath}\` does not end with an extension of Orval's content mapper in the tsconfig (${extensions.map((extension) => `\`${extension}\``).join(', ')}), so TypeScript cannot resolve the models imported from it.`,
    );
  }
}

/**
 * ky takes the place of `fetch` in the inline request functions, so it needs a
 * client built on them, and no option that hands over `fetch` itself.
 */
function validateKyHttpClient(output: NormalizedOutputOptions): void {
  const { client, httpClient, override } = output;
  // A custom client decides for itself what it generates.
  if (httpClient !== OutputHttpClient.KY || !isString(client)) return;

  if (client !== OutputClient.FETCH && !FETCH_HTTP_CLIENTS.has(client)) {
    throw new Error(
      styleText(
        'red',
        `\`httpClient: 'ky'\` is not supported by \`client: '${client}'\`. Use one of: ${[OutputClient.FETCH, ...FETCH_HTTP_CLIENTS].join(', ')}.`,
      ),
    );
  }

  const unsupportedOption = [
    override.fetch.runtimeImplementationStyle === 'shared' &&
      "runtimeImplementationStyle: 'shared'",
    override.fetch.httpClientInjection === 'factory' &&
      "httpClientInjection: 'factory'",
    // The only one of the three that is also read per operation and tag.
    [
      override,
      ...Object.values(override.operations),
      ...Object.values(override.tags),
    ].some((level) => level?.fetch?.useRuntimeFetcher) &&
      'useRuntimeFetcher: true',
  ].find(Boolean);
  if (unsupportedOption) {
    throw new Error(
      styleText(
        'red',
        `\`override.fetch.${unsupportedOption}\` is not supported with \`httpClient: 'ky'\`.`,
      ),
    );
  }
}

/** `{ data, error }` is built by the shared runtime. */
function validateReturnErrors({
  client,
  contentMapper,
  override,
}: NormalizedOutputOptions): void {
  const isServedFromSpec = !!contentMapper?.client;
  if (
    (override.fetch.runtimeImplementationStyle === 'shared' &&
      !isServedFromSpec) ||
    (isString(client) && client !== OutputClient.FETCH)
  ) {
    return;
  }
  const isUsed = [
    override,
    ...Object.values(override.operations),
    ...Object.values(override.tags),
  ].some((level) => level?.fetch?.returnErrors);
  if (isUsed) {
    throw new Error(
      styleText(
        'red',
        isServedFromSpec
          ? '`override.fetch.returnErrors` cannot be combined with `output.contentMapper.client`: the client served from the spec does not use the shared runtime.'
          : "`override.fetch.returnErrors` requires `override.fetch.runtimeImplementationStyle: 'shared'`.",
      ),
    );
  }
}

/** `clientFetch` is the default `fetch` of the shared runtime. */
function validateClientFetch({
  client,
  contentMapper,
  httpClient,
  override,
}: NormalizedOutputOptions): void {
  if (!override.fetch.clientFetch) return;
  if (override.fetch.runtimeImplementationStyle !== 'shared') {
    throw new Error(
      styleText(
        'red',
        "`override.fetch.clientFetch` requires `override.fetch.runtimeImplementationStyle: 'shared'`.",
      ),
    );
  }
  // A custom client can delegate to the fetch client, which then uses the
  // shared runtime only with `httpClient: 'fetch'`.
  const canUseSharedRuntime =
    client === OutputClient.FETCH ||
    (httpClient === OutputHttpClient.FETCH &&
      (!isString(client) || FETCH_HTTP_CLIENTS.has(client)));
  if (!canUseSharedRuntime) {
    const clientLabel = isString(client)
      ? `\`client: '${client}'\``
      : 'a custom `client`';
    throw new Error(
      styleText(
        'red',
        `\`override.fetch.clientFetch\` is not supported by ${clientLabel} with \`httpClient: '${httpClient}'\`, which does not use the shared runtime. Use \`client: 'fetch'\`, or \`httpClient: 'fetch'\` with a custom client or one of: ${[...FETCH_HTTP_CLIENTS].join(', ')}.`,
      ),
    );
  }
  const conflict = [
    override.mutator && '`override.mutator`',
    override.fetch.httpClientInjection === 'factory' &&
      "`override.fetch.httpClientInjection: 'factory'`",
    contentMapper?.client && '`output.contentMapper.client`',
  ].find(Boolean);
  if (conflict) {
    throw new Error(
      styleText(
        'red',
        `\`override.fetch.clientFetch\` cannot be combined with ${conflict}, which would bypass it.`,
      ),
    );
  }
  const { clientFetch } = override.fetch;
  const source = clientFetch.resolvedPath ?? clientFetch.path;
  const overwriting = (
    ['runtimeOutputPath', 'clientConfigOutputPath'] as const
  ).find((option) => {
    const file = override.fetch[option];
    // The path of `clientFetch` can leave out the extension.
    return source === file || source === pathWithoutExtension(file);
  });
  if (overwriting) {
    throw new Error(
      styleText(
        'red',
        `\`override.fetch.${overwriting}\` is the file of \`override.fetch.clientFetch\`, which would be overwritten. Use another path for one of them.`,
      ),
    );
  }
}

function validateRuntimeValidation(output: NormalizedOutputOptions): void {
  const { client, httpClient, override } = output;
  // A custom client or the mcp generator may read any of them.
  if (!isString(client) || client === OutputClient.MCP) return;

  const key = getRuntimeValidationKey(client, httpClient);
  const clientLabel = FETCH_HTTP_CLIENTS.has(client)
    ? `\`client: '${client}'\` with \`httpClient: '${httpClient}'\``
    : `\`client: '${client}'\``;
  for (const name of RUNTIME_VALIDATION_KEYS) {
    if (name === key || !override[name].runtimeValidation?.enabled) continue;
    logger.warn(
      `\`override.${name}.runtimeValidation\` does not validate responses with ${clientLabel}.${key ? ` Use \`override.${key}.runtimeValidation\` instead.` : ''}`,
    );
  }

  if (!key || !override[key].runtimeValidation?.enabled) return;
  if (override[key].runtimeValidation.errorResponses && key !== 'fetch') {
    logger.warn(
      `\`override.${key}.runtimeValidation.errorResponses\` is only supported by the fetch client. Error bodies are returned unvalidated.`,
    );
  }
  if (override[key].runtimeValidation.streamEvents && key !== 'fetch') {
    logger.warn(
      `\`override.${key}.runtimeValidation.streamEvents\` is only supported by the fetch client. Streamed events are yielded unvalidated.`,
    );
  }
  if (getSchemaLibrary(output)) return;

  logger.warn(
    `\`override.${key}.runtimeValidation\` has no effect without \`schemas: { type: 'zod' }\`, \`{ type: 'valibot' }\` or \`{ type: 'effect' }\`. Ignoring.`,
  );
}

/** Rejects a faker `schemasPath` that has nothing to write or would clash. */
function validateFakerSchemasPath(output: NormalizedOutputOptions): void {
  const faker = output.mock.generators.find(
    (g): g is FakerMockOptions =>
      !isFunction(g) && g.type === OutputMockType.FAKER && !!g.schemasPath,
  );
  if (!faker?.schemasPath) return;

  if (faker.schemas !== true) {
    throw new Error(
      styleText(
        'red',
        '`mock.generators[faker].schemasPath` requires `schemas: true` on the same generator. It only moves the schema-level faker factories file.',
      ),
    );
  }
  if (!output.schemas) {
    throw new Error(
      styleText(
        'red',
        '`mock.generators[faker].schemasPath` requires `output.schemas` to be set. Without it the factories are written next to the target as `schemas.faker.ts`.',
      ),
    );
  }
  if (
    output.mock.indexMockFiles &&
    faker.path &&
    upath.resolve(faker.schemasPath) === upath.resolve(faker.path)
  ) {
    throw new Error(
      styleText(
        'red',
        '`mock.generators[faker].schemasPath` cannot be the faker `path` when `indexMockFiles` is true, because both write `index.faker.ts` there. Use a subdirectory such as `<faker path>/schemas`.',
      ),
    );
  }
}

/**
 * Validates that a config value is a valid package specifier (bare specifier
 * or sub-path import like `@acme/models` / `@acme/models/fakers`). Rejects
 * empty, whitespace-only, relative (`./`, `../`), and absolute paths with a
 * clear, actionable error message. No-op when the value is `undefined`.
 */
function validatePackageSpecifier(
  value: string | undefined,
  fieldName: string,
): void {
  if (value === undefined) {
    return;
  }

  if (!value) {
    throw new Error(
      `\`${fieldName}\` must be a non-empty package specifier (e.g. '@acme/models'). Received an empty string.`,
    );
  }

  if (value.trim() === '') {
    throw new Error(
      `\`${fieldName}\` must be a non-empty package specifier (e.g. '@acme/models'). Received a whitespace-only string.`,
    );
  }

  if (value.trim() !== value) {
    throw new Error(
      `\`${fieldName}\` must be a non-empty package specifier (e.g. '@acme/models'). Received a value with leading or trailing whitespace: "${value}"`,
    );
  }

  if (value.startsWith('.')) {
    throw new Error(
      `\`${fieldName}\` must be a package specifier (e.g. '@acme/models'), not a relative path. Received: "${value}"`,
    );
  }

  if (
    nodePath.isAbsolute(value) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.startsWith('\\\\')
  ) {
    throw new Error(
      `\`${fieldName}\` must be a package specifier (e.g. '@acme/models'), not an absolute path. Received: "${value}"`,
    );
  }
}

function looksLikePackageSpecifier(value: string): boolean {
  return (
    !!value &&
    value.trim() === value &&
    !value.startsWith('.') &&
    !nodePath.isAbsolute(value) &&
    !/^[A-Za-z]:[\\/]/.test(value) &&
    !value.startsWith('\\\\')
  );
}

function resolvePackageSpecifier(
  workspace: string,
  value: string,
): string | undefined {
  try {
    return createRequire(nodePath.join(workspace, 'package.json')).resolve(
      value,
    );
  } catch {
    return;
  }
}

function isPackageSpecifierCandidate(
  workspace: string,
  value: string,
): boolean {
  if (!looksLikePackageSpecifier(value)) {
    return false;
  }

  if (existsSync(nodePath.resolve(workspace, value))) {
    return false;
  }

  if (value.startsWith('@')) {
    return true;
  }

  const [packageName] = value.split('/');

  if (!value.includes('/')) {
    return true;
  }

  for (let dir = workspace; ;) {
    if (existsSync(nodePath.join(dir, 'node_modules', packageName))) {
      return true;
    }

    const parent = nodePath.dirname(dir);
    if (parent === dir) {
      return false;
    }

    dir = parent;
  }
}

function normalizeModelTypeChecks(
  { models }: ModelTypeChecksOptions,
  workspace: string,
): NormalizedModelTypeChecksOptions {
  if (!isString(models) || models.trim() === '') {
    throw new Error(
      '`override.modelTypeChecks.models` must name the directory the models are written to.',
    );
  }
  return { models: nodePath.resolve(workspace, models) };
}

function normalizeUnsupportedMode(
  library: 'zod' | 'valibot',
  mode: string = 'warn',
): UnsupportedSchemaMode {
  if (mode !== 'warn' && mode !== 'error') {
    throw new Error(
      `\`override.${library}.unsupported\` must be 'warn' or 'error'.`,
    );
  }
  return mode;
}

function normalizeValibotOptions(
  valibot?: ValibotOptions,
): NormalizedValibotOptions {
  return {
    strict: {
      param: valibot?.strict?.param ?? false,
      query: valibot?.strict?.query ?? false,
      header: valibot?.strict?.header ?? false,
      body: valibot?.strict?.body ?? false,
      response: valibot?.strict?.response ?? false,
    },
    generate: {
      param: valibot?.generate?.param ?? true,
      query: valibot?.generate?.query ?? true,
      header: valibot?.generate?.header ?? true,
      body: valibot?.generate?.body ?? true,
      response: valibot?.generate?.response ?? true,
    },
    exactOptional: valibot?.exactOptional ?? false,
    generateReusableSchemas: valibot?.generateReusableSchemas ?? false,
    unsupported: normalizeUnsupportedMode('valibot', valibot?.unsupported),
  };
}

function normalizeEffectOptions(
  effect?: EffectOptions,
): NormalizedEffectOptions {
  return {
    strict: {
      param: effect?.strict?.param ?? false,
      query: effect?.strict?.query ?? false,
      header: effect?.strict?.header ?? false,
      body: effect?.strict?.body ?? false,
      response: effect?.strict?.response ?? false,
    },
    generate: {
      param: effect?.generate?.param ?? true,
      query: effect?.generate?.query ?? true,
      header: effect?.generate?.header ?? true,
      body: effect?.generate?.body ?? true,
      response: effect?.generate?.response ?? true,
    },
    generateEachHttpStatus: effect?.generateEachHttpStatus ?? false,
    useBrandedTypes: effect?.useBrandedTypes ?? false,
    exactOptional: effect?.exactOptional ?? false,
    version: effect?.version ?? 'auto',
    generateReusableSchemas: effect?.generateReusableSchemas ?? false,
  };
}

/**
 * Resolves `includeSchemaInArguments`, honoring the deprecated
 * `includeZodSchemaInArguments` alias. The new name wins when both are set.
 */
function normalizeIncludeSchemaInArguments(
  override: OverrideOutput | undefined,
): boolean {
  const { includeSchemaInArguments, includeZodSchemaInArguments } =
    override ?? {};

  if (isNullish(includeZodSchemaInArguments)) {
    return includeSchemaInArguments ?? false;
  }

  const conflict =
    !isNullish(includeSchemaInArguments) &&
    includeSchemaInArguments !== includeZodSchemaInArguments;

  logger.warn(
    `\`override.includeZodSchemaInArguments\` is deprecated and will be removed in a future major release. Please use \`override.includeSchemaInArguments\` instead.${
      conflict
        ? ' Both are set to different values, so `override.includeSchemaInArguments` is used.'
        : ''
    }`,
  );

  return includeSchemaInArguments ?? includeZodSchemaInArguments;
}

const ANGULAR_BASE_URL_API_ID_REGEX = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * Normalizes and validates `override.angular.baseUrl` (opt-in Angular DI
 * base-URL composition, see `AngularBaseUrlOptions`).
 *
 * - `apiId` must be an explicit, stable identifier (`/^[A-Za-z][A-Za-z0-9_-]*$/`).
 * - Mutually exclusive with the top-level `output.baseUrl`, which bakes a
 *   static prefix into every generated route for ALL clients — combining
 *   both would double-prefix (or conflict with) every URL.
 * - Only meaningful for the `angular` client; warns (without dropping the
 *   option) when configured for any other client.
 */
function normalizeAngularBaseUrl(
  baseUrl: AngularBaseUrlOptions,
  outputClient: unknown,
  outputBaseUrl: unknown,
): AngularBaseUrlOptions {
  if (!baseUrl.apiId || !ANGULAR_BASE_URL_API_ID_REGEX.test(baseUrl.apiId)) {
    throw new Error(
      styleText(
        'red',
        `\`override.angular.baseUrl.apiId\` must be a non-empty string matching /^[A-Za-z][A-Za-z0-9_-]*$/ (got: ${JSON.stringify(baseUrl.apiId)}).`,
      ),
    );
  }

  if (outputBaseUrl !== undefined) {
    throw new Error(
      styleText(
        'red',
        "`override.angular.baseUrl` cannot be combined with the top-level `output.baseUrl`. Remove `output.baseUrl` — the base-URL token's server-URL fallback is resolved from the specification's `servers` field, or provide a custom resolver via the generated `provide<Api>BaseUrlResolver` helper.",
      ),
    );
  }

  if (outputClient !== OutputClient.ANGULAR) {
    logger.warn(
      `\`override.angular.baseUrl\` is only supported by the \`angular\` client. It has no effect for other clients.`,
    );
  }

  return {
    apiId: baseUrl.apiId,
    ...(baseUrl.index !== undefined ? { index: baseUrl.index } : {}),
    ...(baseUrl.variables ? { variables: baseUrl.variables } : {}),
  };
}

export async function normalizeOptions(
  optionsExport: OptionsExport,
  workspace = process.cwd(),
  globalOptions: GlobalOptions = {},
): Promise<NormalizedOptions> {
  const options = await (isFunction(optionsExport)
    ? optionsExport()
    : optionsExport);

  if (!options.input) {
    throw new Error(styleText('red', `Config requires an input.`));
  }

  if (!options.output) {
    throw new Error(styleText('red', `Config requires an output.`));
  }

  const inputOptions: InputOptions =
    isString(options.input) || Array.isArray(options.input)
      ? { target: options.input }
      : options.input;

  const outputOptions = isString(options.output)
    ? { target: options.output }
    : options.output;

  const outputWorkspace = normalizePath(
    outputOptions.workspace ?? '',
    workspace,
  );

  const { clean, client, httpClient, mode } = globalOptions;

  const tsconfig = await loadTsconfig(
    outputOptions.tsconfig ?? globalOptions.tsconfig,
    workspace,
  );

  const resolveTsconfigPath = createTsconfigPathsResolver(
    outputOptions.tsconfig ?? globalOptions.tsconfig,
    workspace,
  );

  const packageJson = await loadPackageJson(
    outputOptions.packageJson ?? globalOptions.packageJson,
    workspace,
  );

  // Normalize the `mock` option into a canonical `NormalizedMocksConfig`
  // so the rest of the pipeline can iterate `generators` uniformly without
  // branching on the input shape (boolean shorthand, function form, or
  // object form).
  const mocksOption = outputOptions.mock ?? globalOptions.mock;
  let mocks: NormalizedMocksConfig = {
    indexMockFiles: false,
    inline: false,
    generators: [],
  };
  if (isBoolean(mocksOption) && mocksOption) {
    // `mock: true` shorthand emits both an MSW handler file and a faker
    // factory file using default options for each.
    mocks = {
      indexMockFiles: false,
      inline: false,
      generators: [
        await getDefaultMockOptionsForType(OutputMockType.MSW),
        await getDefaultMockOptionsForType(OutputMockType.FAKER),
      ],
    };
  } else if (isFunction(mocksOption)) {
    // Function form treats the entire mocks option as a single
    // ClientMockBuilder. Wrap it in the array so writers can still iterate.
    mocks = { indexMockFiles: false, inline: false, generators: [mocksOption] };
  } else if (mocksOption && typeof mocksOption === 'object') {
    if (!Array.isArray(mocksOption.generators)) {
      throw new TypeError(
        'mock.generators must be an array of generator entries (e.g. [{ type: "msw" }]).',
      );
    }
    const sharedMockPath =
      mocksOption.path && isString(mocksOption.path)
        ? normalizePath(mocksOption.path, outputWorkspace)
        : undefined;
    mocks = {
      indexMockFiles: mocksOption.indexMockFiles ?? false,
      path: sharedMockPath,
      inline: mocksOption.inline ?? false,
      fixtures: mocksOption.fixtures ?? false,
      generators: await Promise.all(
        mocksOption.generators.map(async (m) =>
          isFunction(m)
            ? m
            : ({
                ...(await getDefaultMockOptionsForType(m.type)),
                ...m,
                path:
                  m.path && isString(m.path)
                    ? normalizePath(m.path, outputWorkspace)
                    : sharedMockPath,
                ...(m.type === OutputMockType.FAKER &&
                  m.schemasPath &&
                  isString(m.schemasPath) && {
                    schemasPath: normalizePath(m.schemasPath, outputWorkspace),
                  }),
              } as GlobalMockOptions),
        ),
      ),
    };
  }

  const seenMockTypes = new Set<string>();
  for (const entry of mocks.generators) {
    if (isFunction(entry)) continue;
    if (seenMockTypes.has(entry.type)) {
      throw new Error(
        `Duplicate mock generator type "${entry.type}". Each type can only appear once in mock.generators.`,
      );
    }
    seenMockTypes.add(entry.type);

    if (entry.type === OutputMockType.FAKER) {
      validatePackageSpecifier(
        entry.schemasImportPath,
        'mock.generators[faker].schemasImportPath',
      );
      validatePackageSpecifier(
        entry.importPath,
        'mock.generators[faker].importPath',
      );
      // The specifier has to resolve to the `index.faker.ts` barrel, which
      // Orval only writes with `indexMockFiles`.
      if (entry.importPath && !mocks.indexMockFiles) {
        throw new Error(
          '`mock.generators[faker].importPath` requires `mock.indexMockFiles: true`.',
        );
      }
    }
  }

  const defaultFileExtension = '.ts';
  const outputFileExtension =
    outputOptions.fileExtension ?? defaultFileExtension;
  const outputTarget = globalOptions.output
    ? normalizePath(globalOptions.output, process.cwd())
    : normalizePath(outputOptions.target, outputWorkspace);
  // Same resolution as `clean`: an existing directory target means inside it,
  // otherwise the target's parent directory.
  const { dirname: outputTargetDirname, filename: outputTargetFilename } =
    getFileInfo(outputTarget, { extension: outputFileExtension });

  // Reusable Zod schemas land in `*.zod.ts` files by default so they sit
  // alongside any existing TypeScript types without a name collision. We
  // expose this as a separate `schemaFileExtension` field (not by flipping
  // the global `fileExtension`) so that non-schema writers (mode writers,
  // mock writers, the workspace barrel) keep their own extensions and don't
  // start emitting `*.zod.ts` for unrelated artifacts. A user-set
  // `output.fileExtension` overrides this default at the call site.
  const isZodSchemasOutput =
    !!outputOptions.schemas &&
    ((!isString(outputOptions.schemas) &&
      outputOptions.schemas.type === 'zod') ||
      (isString(outputOptions.schemas) &&
        (outputOptions.client ?? client) === 'zod' &&
        outputOptions.override?.zod?.generateReusableSchemas === true));
  const moduleSchemaType =
    outputOptions.schemas && !isString(outputOptions.schemas)
      ? outputOptions.schemas.type
      : undefined;
  const defaultSchemaFileExtension = isZodSchemasOutput
    ? '.zod.ts'
    : isModuleSchemaType(moduleSchemaType)
      ? `.${moduleSchemaType}.ts`
      : defaultFileExtension;

  const factoryMethodsConfig = outputOptions.factoryMethods;
  let factoryMethods: NormalizedFactoryMethodsOptions | undefined = undefined;

  if (factoryMethodsConfig) {
    factoryMethods = {
      functionNamePrefix: factoryMethodsConfig.functionNamePrefix ?? 'create',
      mode: factoryMethodsConfig.mode ?? 'split',
      outputDirectory: factoryMethodsConfig.outputDirectory
        ? normalizePath(factoryMethodsConfig.outputDirectory, outputWorkspace)
        : outputOptions.schemas
          ? normalizePath(
              isString(outputOptions.schemas)
                ? outputOptions.schemas
                : outputOptions.schemas.path,
              outputWorkspace,
            )
          : normalizePath(outputWorkspace, outputWorkspace),
      includeOptionalProperty:
        factoryMethodsConfig.includeOptionalProperty ?? true,
    };
  }

  // `useQuery` / `useMutation` defaults are applied per-verb in
  // `query-generator.ts` so we can tell "unset" from "explicit true" (#2376).
  const globalQueryOptions: NormalizedQueryOptions = {
    signal: true,
    shouldExportMutatorHooks: true,
    shouldExportHttpClient: true,
    shouldExportKeys: true,
    shouldFilterQueryKey: false,
    shouldSplitQueryKey: false,
    ...normalizeQueryOptions(
      outputOptions.override?.query,
      outputWorkspace,
      {},
      resolveTsconfigPath,
    ),
  };

  const includeSchemaInArguments = normalizeIncludeSchemaInArguments(
    outputOptions.override,
  );
  const mutatorForOperation = outputOptions.override?.mutatorForOperation;

  const normalizedOptions: NormalizedOptions = {
    input: {
      target: globalOptions.input
        ? Array.isArray(globalOptions.input)
          ? await resolveFirstValidTarget(
              globalOptions.input,
              process.cwd(),
              inputOptions.parserOptions,
            )
          : normalizePathOrUrl(globalOptions.input, process.cwd())
        : Array.isArray(inputOptions.target)
          ? await resolveFirstValidTarget(
              inputOptions.target,
              workspace,
              inputOptions.parserOptions,
            )
          : normalizeInputTarget(inputOptions.target, workspace),
      override: {
        transformer: normalizePath(
          inputOptions.override?.transformer,
          workspace,
        ),
      },
      unsafeDisableValidation: inputOptions.unsafeDisableValidation ?? false,
      filters: inputOptions.filters,
      parserOptions: inputOptions.parserOptions,
    },
    output: {
      // Unset only for schemas-only outputs (validated below); the API builder
      // and writers check for it before generating operations.
      target: outputTarget as string,
      schemas: normalizeSchemasOption(outputOptions.schemas, outputWorkspace),
      operationSchemas: outputOptions.operationSchemas
        ? normalizePath(outputOptions.operationSchemas, outputWorkspace)
        : undefined,
      namingConvention:
        outputOptions.namingConvention ?? NamingConvention.CAMEL_CASE,
      fileExtension: outputOptions.fileExtension ?? defaultFileExtension,
      schemaFileExtension:
        outputOptions.schemaFileExtension ??
        outputOptions.fileExtension ??
        defaultSchemaFileExtension,
      workspace: outputOptions.workspace ? outputWorkspace : undefined,
      workspaceExports: outputOptions.workspaceExports,
      client: outputOptions.client ?? client ?? OutputClient.AXIOS_FUNCTIONS,
      httpClient:
        outputOptions.httpClient ??
        httpClient ??
        // Auto-detect: use Angular HttpClient for angular-query by default
        ((outputOptions.client ?? client) === OutputClient.ANGULAR_QUERY
          ? OutputHttpClient.ANGULAR
          : OutputHttpClient.FETCH),
      mode: normalizeOutputMode(outputOptions.mode ?? mode),
      mock: mocks,
      clean: outputOptions.clean ?? clean ?? false,
      skipIfUnchanged:
        globalOptions.skipIfUnchanged ?? outputOptions.skipIfUnchanged ?? false,
      docs: outputOptions.docs ?? false,
      formatter: outputOptions.formatter ?? globalOptions.formatter,
      tsconfig,
      packageJson,
      headers: outputOptions.headers ?? false,
      indexFiles: outputOptions.indexFiles ?? true,
      baseUrl: outputOptions.baseUrl,
      unionAddMissingProperties:
        outputOptions.unionAddMissingProperties ?? false,
      factoryMethods,
      tagsSplitDeduplication: outputOptions.tagsSplitDeduplication ?? false,
      commonTypesFileName: outputOptions.commonTypesFileName ?? 'common-types',
      operationManifest: normalizeOperationManifestOption(
        outputOptions.operationManifest,
        outputWorkspace,
      ),
      override: {
        ...outputOptions.override,
        mock: {
          arrayMin: outputOptions.override?.mock?.arrayMin ?? 1,
          arrayMax: outputOptions.override?.mock?.arrayMax ?? 10,
          stringMin: outputOptions.override?.mock?.stringMin ?? 10,
          stringMax: outputOptions.override?.mock?.stringMax ?? 20,
          fractionDigits: outputOptions.override?.mock?.fractionDigits ?? 2,
          ...outputOptions.override?.mock,
        },
        operations: normalizeOperationsAndTags(
          outputOptions.override?.operations ?? {},
          outputWorkspace,
          {
            query: globalQueryOptions,
            angularProvideIn: outputOptions.override?.angular?.provideIn,
          },
          'operations',
          resolveTsconfigPath,
        ),
        tags: normalizeOperationsAndTags(
          outputOptions.override?.tags ?? {},
          outputWorkspace,
          {
            query: globalQueryOptions,
            angularProvideIn: outputOptions.override?.angular?.provideIn,
          },
          'tags',
          resolveTsconfigPath,
        ),
        mutator: normalizeMutator(
          outputWorkspace,
          outputOptions.override?.mutator,
          resolveTsconfigPath,
        ),
        mutatorForOperation: mutatorForOperation
          ? (operation) =>
              normalizeMutator(
                outputWorkspace,
                mutatorForOperation(operation),
                resolveTsconfigPath,
              )
          : undefined,
        formData: createFormData(
          outputWorkspace,
          outputOptions.override?.formData,
          resolveTsconfigPath,
        ),
        formUrlEncoded:
          (isBoolean(outputOptions.override?.formUrlEncoded)
            ? outputOptions.override.formUrlEncoded
            : normalizeMutator(
                outputWorkspace,
                outputOptions.override?.formUrlEncoded,
                resolveTsconfigPath,
              )) ?? true,
        paramsSerializer: normalizeMutator(
          outputWorkspace,
          outputOptions.override?.paramsSerializer,
          resolveTsconfigPath,
        ),
        paramsFilter: normalizeMutator(
          outputWorkspace,
          outputOptions.override?.paramsFilter,
          resolveTsconfigPath,
        ),
        header:
          outputOptions.override?.header === false
            ? false
            : isFunction(outputOptions.override?.header)
              ? outputOptions.override.header
              : getDefaultFilesHeader,
        requestOptions: outputOptions.override?.requestOptions ?? true,
        lockedRequestOptions: outputOptions.override?.lockedRequestOptions,
        namingConvention: outputOptions.override?.namingConvention ?? {},
        components: {
          schemas: {
            prefix: outputOptions.override?.components?.schemas?.prefix ?? '',
            suffix: RefComponentSuffix.schemas,
            itemPrefix:
              outputOptions.override?.components?.schemas?.itemPrefix ?? '',
            itemSuffix:
              outputOptions.override?.components?.schemas?.itemSuffix ?? 'Item',
            ...outputOptions.override?.components?.schemas,
          },
          responses: {
            prefix: outputOptions.override?.components?.responses?.prefix ?? '',
            suffix: RefComponentSuffix.responses,
            ...outputOptions.override?.components?.responses,
          },
          parameters: {
            prefix:
              outputOptions.override?.components?.parameters?.prefix ?? '',
            suffix: RefComponentSuffix.parameters,
            ...outputOptions.override?.components?.parameters,
          },
          requestBodies: {
            prefix:
              outputOptions.override?.components?.requestBodies?.prefix ?? '',
            suffix: RefComponentSuffix.requestBodies,
            ...outputOptions.override?.components?.requestBodies,
          },
        },
        hono: normalizeHonoOptions(outputOptions.override?.hono, workspace),
        mcp: normalizeMcpOptions(outputOptions.override?.mcp, workspace),
        jsDoc: normalizeJSDocOptions(outputOptions.override?.jsDoc),
        query: globalQueryOptions,
        zod: {
          strict: {
            param: outputOptions.override?.zod?.strict?.param ?? false,
            query: outputOptions.override?.zod?.strict?.query ?? false,
            header: outputOptions.override?.zod?.strict?.header ?? false,
            body: outputOptions.override?.zod?.strict?.body ?? false,
            response: outputOptions.override?.zod?.strict?.response ?? false,
          },
          generate: {
            param: outputOptions.override?.zod?.generate?.param ?? true,
            query: outputOptions.override?.zod?.generate?.query ?? true,
            header: outputOptions.override?.zod?.generate?.header ?? true,
            body: outputOptions.override?.zod?.generate?.body ?? true,
            response: outputOptions.override?.zod?.generate?.response ?? true,
          },
          coerce: {
            param: outputOptions.override?.zod?.coerce?.param ?? false,
            query: outputOptions.override?.zod?.coerce?.query ?? false,
            header: outputOptions.override?.zod?.coerce?.header ?? false,
            body: outputOptions.override?.zod?.coerce?.body ?? false,
            response: outputOptions.override?.zod?.coerce?.response ?? false,
          },
          preprocess: {
            ...(outputOptions.override?.zod?.preprocess?.param
              ? {
                  param: normalizeMutator(
                    outputWorkspace,
                    outputOptions.override.zod.preprocess.param,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
            ...(outputOptions.override?.zod?.preprocess?.query
              ? {
                  query: normalizeMutator(
                    outputWorkspace,
                    outputOptions.override.zod.preprocess.query,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
            ...(outputOptions.override?.zod?.preprocess?.header
              ? {
                  header: normalizeMutator(
                    outputWorkspace,
                    outputOptions.override.zod.preprocess.header,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
            ...(outputOptions.override?.zod?.preprocess?.body
              ? {
                  body: normalizeMutator(
                    outputWorkspace,
                    outputOptions.override.zod.preprocess.body,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
            ...(outputOptions.override?.zod?.preprocess?.response
              ? {
                  response: normalizeMutator(
                    outputWorkspace,
                    outputOptions.override.zod.preprocess.response,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
          },
          ...(outputOptions.override?.zod?.params
            ? {
                params: normalizeMutator(
                  outputWorkspace,
                  outputOptions.override.zod.params,
                  resolveTsconfigPath,
                ),
              }
            : {}),

          schemaExtension: outputOptions.override?.zod?.schemaExtension,

          variant: outputOptions.override?.zod?.variant ?? 'classic',
          version: outputOptions.override?.zod?.version ?? 'auto',
          generateEachHttpStatus:
            outputOptions.override?.zod?.generateEachHttpStatus ?? false,
          useBrandedTypes:
            outputOptions.override?.zod?.useBrandedTypes ?? false,
          generateReusableSchemas:
            outputOptions.override?.zod?.generateReusableSchemas ?? false,
          generateMeta: outputOptions.override?.zod?.generateMeta ?? false,
          generateDiscriminatedUnion:
            outputOptions.override?.zod?.generateDiscriminatedUnion ?? false,
          generateXor: outputOptions.override?.zod?.generateXor ?? false,
          unsupported: normalizeUnsupportedMode(
            'zod',
            outputOptions.override?.zod?.unsupported,
          ),
          exactOptional: outputOptions.override?.zod?.exactOptional ?? false,
          generateCompanionTypes:
            outputOptions.override?.zod?.generateCompanionTypes ?? false,
          dateTimeOptions: outputOptions.override?.zod?.dateTimeOptions ?? {
            offset: true,
          },
          timeOptions: outputOptions.override?.zod?.timeOptions ?? {},
        },
        effect: normalizeEffectOptions(outputOptions.override?.effect),
        valibot: normalizeValibotOptions(outputOptions.override?.valibot),
        swr: {
          generateErrorTypes: false,
          ...outputOptions.override?.swr,
        },
        angular: {
          provideIn: outputOptions.override?.angular?.provideIn ?? 'root',
          client:
            outputOptions.override?.angular?.retrievalClient ??
            outputOptions.override?.angular?.client ??
            'httpClient',
          runtimeValidation: normalizeAngularRuntimeValidation(
            outputOptions.override?.angular?.runtimeValidation,
          ),
          queryObjectSerialization:
            outputOptions.override?.angular?.queryObjectSerialization ?? 'spec',
          ...(outputOptions.override?.angular?.observeMode === undefined
            ? {}
            : { observeMode: outputOptions.override.angular.observeMode }),
          observeOverloads:
            outputOptions.override?.angular?.observeOverloads ?? true,
          ...(outputOptions.override?.angular?.httpResource
            ? {
                httpResource: normalizeAngularHttpResource(
                  outputOptions.override.angular.httpResource,
                  outputWorkspace,
                  resolveTsconfigPath,
                ),
              }
            : {}),
          ...(outputOptions.override?.angular?.baseUrl
            ? {
                baseUrl: normalizeAngularBaseUrl(
                  outputOptions.override.angular.baseUrl,
                  outputOptions.client ?? client,
                  outputOptions.baseUrl,
                ),
              }
            : {}),
        },
        axios: {
          includeHttpResponseReturnType:
            outputOptions.override?.axios?.includeHttpResponseReturnType ??
            false,
        },
        fetch: {
          // Spread first so an explicit `undefined` cannot erase a default below.
          ...outputOptions.override?.fetch,
          includeHttpResponseReturnType:
            outputOptions.override?.fetch?.includeHttpResponseReturnType ??
            true,
          forceSuccessResponse:
            outputOptions.override?.fetch?.forceSuccessResponse ?? false,
          serializeResponseHeaders:
            outputOptions.override?.fetch?.serializeResponseHeaders ?? false,
          runtimeValidation: normalizeRuntimeValidation(
            outputOptions.override?.fetch?.runtimeValidation,
          ),
          useRuntimeFetcher:
            outputOptions.override?.fetch?.useRuntimeFetcher ?? false,
          ...(outputOptions.override?.fetch?.httpClientInjection
            ? {
                httpClientInjection:
                  outputOptions.override.fetch.httpClientInjection,
              }
            : {}),
          ...(outputOptions.override?.fetch?.arrayFormat
            ? { arrayFormat: outputOptions.override.fetch.arrayFormat }
            : {}),
          ...(outputOptions.override?.fetch?.jsonReviver
            ? {
                jsonReviver: normalizeMutator(
                  outputWorkspace,
                  outputOptions.override.fetch.jsonReviver,
                  resolveTsconfigPath,
                ),
              }
            : {}),
          clientFetch: normalizeMutator(
            outputWorkspace,
            outputOptions.override?.fetch?.clientFetch,
            resolveTsconfigPath,
          ),
          runtimeImplementationStyle:
            outputOptions.override?.fetch?.runtimeImplementationStyle ??
            'inline',
          runtimeOutputPath: normalizePath(
            outputOptions.override?.fetch?.runtimeOutputPath ??
              nodePath.join(
                outputTargetDirname,
                `runtime${outputFileExtension}`,
              ),
            outputWorkspace,
          ),
          clientConfigOutputPath: normalizePath(
            outputOptions.override?.fetch?.clientConfigOutputPath ??
              nodePath.join(
                outputTargetDirname,
                // Named after the target, so that outputs in the same folder
                // don't replace each other's `clientFetch`.
                `${outputOptions.override?.fetch?.clientFetch ? `${outputTargetFilename}.` : ''}client-config${outputFileExtension}`,
              ),
            outputWorkspace,
          ),
        },
        useDates:
          (outputOptions.override?.useDates ?? false) ||
          (outputOptions.override?.useDatesTransform ?? false),
        useDatesTransform: outputOptions.override?.useDatesTransform ?? false,
        useBrandedTypes: outputOptions.override?.useBrandedTypes ?? false,
        formatType: normalizeFormatType(outputOptions.override?.formatType),
        ...(outputOptions.override?.modelTypeChecks
          ? {
              modelTypeChecks: normalizeModelTypeChecks(
                outputOptions.override.modelTypeChecks,
                outputWorkspace,
              ),
            }
          : {}),
        useDeprecatedOperations:
          outputOptions.override?.useDeprecatedOperations ?? true,
        // The content mapper's spec has no runtime values for `const` or
        // `enum` to import.
        enumGenerationType:
          outputOptions.override?.enumGenerationType ??
          (outputOptions.contentMapper?.schemas ? 'union' : 'const'),
        useReadonly: outputOptions.override?.useReadonly ?? false,
        useReadonlyArrays:
          outputOptions.override?.useReadonlyArrays ??
          outputOptions.override?.useReadonly ??
          false,
        suppressReadonlyModifier:
          outputOptions.override?.suppressReadonlyModifier ?? false,
        preserveReadonlyRequestBodies:
          outputOptions.override?.preserveReadonlyRequestBodies ?? 'strip',
        splitByContentType: outputOptions.override?.splitByContentType ?? false,
        aliasCombinedTypes: outputOptions.override?.aliasCombinedTypes ?? false,
        includeSchemaInArguments,
        // Mirrors the resolved value for plugins that still read the old name
        includeZodSchemaInArguments: includeSchemaInArguments,
      },
      allParamsOptional: outputOptions.allParamsOptional ?? false,
      urlEncodeParameters: outputOptions.urlEncodeParameters ?? false,
      optionsParamRequired: outputOptions.optionsParamRequired ?? false,
      propertySortOrder:
        outputOptions.propertySortOrder ?? PropertySortOrder.SPECIFICATION,
    },
    hooks: options.hooks ? normalizeHooks(options.hooks) : {},
  };

  if (!normalizedOptions.input.target) {
    throw new Error(styleText('red', `Config requires an input target.`));
  }

  if (
    outputOptions.contentMapper?.client &&
    !outputOptions.contentMapper.schemas
  ) {
    throw new Error(
      '`output.contentMapper.client` requires `output.contentMapper.schemas`: the client and the models are served from the spec as one module.',
    );
  }

  if (
    outputOptions.contentMapper?.mock &&
    !outputOptions.contentMapper.client
  ) {
    throw new Error(
      '`output.contentMapper.mock` requires `output.contentMapper.client`: the mocks and the client are served from the spec as one module.',
    );
  }

  if (
    !normalizedOptions.output.target &&
    !normalizedOptions.output.schemas &&
    !outputOptions.contentMapper?.client
  ) {
    throw new Error(
      styleText('red', `Config requires an output target or schemas.`),
    );
  }

  // `client` requires `schemas`, so `schemas` covers every output the content
  // mapper serves.
  if (
    outputOptions.contentMapper?.debugOutputPath &&
    !outputOptions.contentMapper.schemas
  ) {
    throw new Error(
      '`output.contentMapper.debugOutputPath` has nothing to show: enable an output that the content mapper serves, such as `output.contentMapper.schemas`.',
    );
  }

  if (outputOptions.contentMapper?.schemas) {
    normalizedOptions.output.contentMapper = normalizeContentMapperOption(
      globalOptions.input ?? inputOptions.target,
      normalizedOptions.input.target,
      outputOptions.contentMapper,
      outputWorkspace,
    );
    validateContentMapper(
      normalizedOptions.output,
      outputOptions.override?.enumGenerationType,
    );
  }

  await validateSchemaRoutes(normalizedOptions.output);
  validateKyHttpClient(normalizedOptions.output);
  validateReturnErrors(normalizedOptions.output);
  validateClientFetch(normalizedOptions.output);
  validateRuntimeValidation(normalizedOptions.output);

  if (
    normalizedOptions.output.target &&
    // The client served from the spec ignores the shared runtime.
    !normalizedOptions.output.contentMapper?.client &&
    mutatorForOperation &&
    normalizedOptions.output.override.fetch.runtimeImplementationStyle ===
      'shared'
  ) {
    const { client, httpClient } = normalizedOptions.output;
    // Custom generators can delegate to the built-in fetch client.
    if (
      client === OutputClient.FETCH ||
      (httpClient === OutputHttpClient.FETCH &&
        (isFunction(client) || FETCH_HTTP_CLIENTS.has(client)))
    ) {
      throw new Error(
        'mutatorForOperation requires the inline fetch runtime. The shared runtime uses one transport for all operations.',
      );
    }
  }

  // The faker generator's `schemasImportPath` overrides where schema-level
  // faker factories are imported from. Those factories are only emitted when
  // `schemas: true`, and the override is only meaningful in package-import
  // mode (`schemas.importPath`). Require both so a standalone
  // `schemasImportPath` fails fast instead of silently doing nothing.
  const fakerWithSchemasImportPath =
    normalizedOptions.output.mock.generators.find(
      (g): g is FakerMockOptions =>
        !isFunction(g) &&
        g.type === OutputMockType.FAKER &&
        !!g.schemasImportPath,
    );
  if (fakerWithSchemasImportPath) {
    if (fakerWithSchemasImportPath.schemas !== true) {
      throw new Error(
        styleText(
          'red',
          `\`mock.generators[faker].schemasImportPath\` requires \`schemas: true\` on the same generator. Schema-level faker factories are only emitted when \`schemas: true\`.`,
        ),
      );
    }
    if (
      !fakerWithSchemasImportPath.schemasPath &&
      !(
        isObject(normalizedOptions.output.schemas) &&
        normalizedOptions.output.schemas.importPath
      )
    ) {
      throw new Error(
        styleText(
          'red',
          `\`mock.generators[faker].schemasImportPath\` requires \`schemas.importPath\` or \`schemasPath\` to also be set. It overrides the package specifier used for importing schema-level faker factories.`,
        ),
      );
    }
  }

  validateFakerSchemasPath(normalizedOptions.output);
  validateMockFixtures(normalizedOptions.output);

  // `paramsFilter` is only consumed by the Angular generator. That runs for
  // the `angular` client (regardless of `httpClient`, which stays at its
  // `fetch` default there) and for `angular-query` when it resolves to the
  // Angular HttpClient. For any other client the mutator would be imported
  // but never called, so fail fast instead of emitting a dead import.
  const usesAngularGenerator =
    normalizedOptions.output.client === OutputClient.ANGULAR ||
    (normalizedOptions.output.client === OutputClient.ANGULAR_QUERY &&
      normalizedOptions.output.httpClient === OutputHttpClient.ANGULAR);
  if (normalizedOptions.output.override.paramsFilter && !usesAngularGenerator) {
    throw new Error(
      styleText(
        'red',
        `\`override.paramsFilter\` is only supported by the Angular generator (the \`angular\` client, or \`angular-query\` with \`httpClient: 'angular'\`). It has no effect for other clients — use \`override.paramsSerializer\` instead.`,
      ),
    );
  }
  if (!usesAngularGenerator) {
    const offendingOperation = Object.entries(
      normalizedOptions.output.override.operations,
    ).find(([, opOverride]) => opOverride?.paramsFilter)?.[0];
    if (offendingOperation) {
      throw new Error(
        styleText(
          'red',
          `\`override.operations["${offendingOperation}"].paramsFilter\` is only supported by the Angular generator (the \`angular\` client, or \`angular-query\` with \`httpClient: 'angular'\`). It has no effect for other clients — use \`override.paramsSerializer\` instead.`,
        ),
      );
    }
    const offendingTag = Object.entries(
      normalizedOptions.output.override.tags,
    ).find(([, tagOverride]) => tagOverride?.paramsFilter)?.[0];
    if (offendingTag) {
      throw new Error(
        styleText(
          'red',
          `\`override.tags["${offendingTag}"].paramsFilter\` is only supported by the Angular generator (the \`angular\` client, or \`angular-query\` with \`httpClient: 'angular'\`). It has no effect for other clients — use \`override.paramsSerializer\` instead.`,
        ),
      );
    }
  }

  // In tag modes the Angular service class of a tag bucket reads its
  // `provideIn` from the `override.tags` entry whose key maps to that bucket.
  // Two keys mapping to the same bucket (`Pet Store` and `pet-store`) would
  // make that pick depend on key order, so reject the config instead.
  if (
    normalizedOptions.output.client === OutputClient.ANGULAR &&
    tagBucketModes.has(normalizedOptions.output.mode)
  ) {
    const tagKeyOwners = new Map<string, string>();
    for (const tag of Object.keys(normalizedOptions.output.override.tags)) {
      const tagKey = getTagKey(tag);
      const owner = tagKeyOwners.get(tagKey);
      if (owner !== undefined) {
        throw new Error(
          styleText(
            'red',
            `\`override.tags["${owner}"]\` and \`override.tags["${tag}"]\` both resolve to the "${tagKey}" tag. Keep a single entry per tag.`,
          ),
        );
      }
      tagKeyOwners.set(tagKey, tag);
    }
  }

  if (
    isFetchBasedHttpClient(normalizedOptions.output.httpClient) &&
    normalizedOptions.output.optionsParamRequired &&
    normalizedOptions.output.override.requestOptions !== false
  ) {
    const { name, type } = getHttpClientOptions(
      normalizedOptions.output.httpClient,
    );
    logger.warn(
      `With \`httpClient: '${name}'\`, \`optionsParamRequired: true\` cannot make the generated \`options\` parameter required. The ${name} \`options\` parameter remains optional with type \`${type}\` (\`optionsParamRequired\` may still affect other generated parameters). Set \`httpClient: 'axios'\` to make the \`options\` parameter required.`,
    );
  }

  return normalizedOptions;
}

/**
 * Resolves a mutator path written as an import specifier to the file it
 * names: first as a package, then through the tsconfig `paths` aliases. A
 * file at that path relative to the workspace takes precedence over an alias,
 * so such configs keep their relative import.
 */
function resolveMutatorSpecifier(
  workspace: string,
  value: string,
  resolveTsconfigPath?: TsconfigPathsResolver,
): string | undefined {
  if (!looksLikePackageSpecifier(value)) {
    return undefined;
  }

  const packagePath = resolvePackageSpecifier(workspace, value);
  if (packagePath || existsSync(nodePath.resolve(workspace, value))) {
    return packagePath;
  }

  return resolveTsconfigPath?.(value);
}

function normalizeMutator(
  workspace: string,
  mutator?: Mutator,
  resolveTsconfigPath?: TsconfigPathsResolver,
): NormalizedMutator | undefined {
  if (isString(mutator)) {
    return normalizeMutator(workspace, { path: mutator }, resolveTsconfigPath);
  }

  if (isObject(mutator)) {
    const m = mutator as Exclude<Mutator, string>;
    if (!m.path) {
      throw new Error(styleText('red', `Mutator requires a path.`));
    }

    const resolvedPath = resolveMutatorSpecifier(
      workspace,
      m.path,
      resolveTsconfigPath,
    );
    const isPackageSpecifier =
      !!resolvedPath || isPackageSpecifierCandidate(workspace, m.path);

    // Unset fields stay in the result as `undefined`. `mergeDeep` combines the
    // override levels, and a missing field would keep the outer mutator's value.
    return {
      path: isPackageSpecifier ? m.path : nodePath.resolve(workspace, m.path),
      resolvedPath,
      name: m.name,
      default: m.default ?? !m.name,
      alias: m.alias,
      external: m.external,
      extension: m.extension,
      useHooks: m.useHooks,
      inferred: m.inferred,
    };
  }

  return undefined;
}

function normalizeAngularHttpResource(
  { mutator, ...options }: AngularHttpResourceOptions,
  workspace: string,
  resolveTsconfigPath?: TsconfigPathsResolver,
): NormalizedAngularHttpResourceOptions {
  return {
    ...options,
    ...(mutator
      ? { mutator: normalizeMutator(workspace, mutator, resolveTsconfigPath) }
      : {}),
  };
}

async function resolveFirstValidTarget(
  targets: string[],
  workspace: string,
  parserOptions?: InputOptions['parserOptions'],
): Promise<string> {
  for (const target of targets) {
    if (isUrl(target)) {
      try {
        const getHeaders = (url: string) =>
          getHeadersForUrl(url, parserOptions?.headers);
        const headResponse = await fetchWithTimeout(target, {
          method: 'HEAD',
          getHeaders,
        });

        if (headResponse.ok) {
          return target;
        }

        if (headResponse.status === 405 || headResponse.status === 501) {
          const getResponse = await fetchWithTimeout(target, {
            method: 'GET',
            getHeaders,
          });

          if (getResponse.ok) {
            return target;
          }
        }
      } catch {
        continue;
      }

      continue;
    }

    const resolvedTarget = normalizePath(target, workspace);

    try {
      await access(resolvedTarget);
      return resolvedTarget;
    } catch {
      continue;
    }
  }

  throw new Error(
    styleText(
      'red',
      `None of the input targets could be resolved:\n${targets.map((target) => `  - ${target}`).join('\n')}`,
    ),
  );
}

export function getHeadersForUrl(
  url: string,
  headersConfig?: NonNullable<InputOptions['parserOptions']>['headers'],
): Record<string, string> {
  if (!headersConfig) return {};

  const { hostname } = new URL(url);
  const matchedHeaders: Record<string, string> = {};

  for (const headerEntry of headersConfig) {
    if (
      headerEntry.domains.some(
        (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
      )
    ) {
      Object.assign(matchedHeaders, headerEntry.headers);
    }
  }

  return matchedHeaders;
}

async function fetchWithTimeout(
  target: string,
  {
    method,
    getHeaders,
  }: {
    method: string;
    getHeaders: (url: string) => Record<string, string>;
  },
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, INPUT_TARGET_FETCH_TIMEOUT_MS);

  try {
    return await fetchFollowingRedirects(target, {
      getHeaders,
      init: { method, signal: controller.signal },
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalizeInputTarget(
  target: string | Record<string, unknown> | OpenApiDocument,
  workspace: string,
): string | OpenApiDocument {
  if (typeof target === 'string') {
    return isUrl(target) ? target : normalizePath(target, workspace);
  }

  return target as OpenApiDocument;
}

function normalizePathOrUrl<T>(path: T, workspace: string) {
  if (isString(path) && !isUrl(path)) {
    return normalizePath(path, workspace);
  }

  return path;
}

export function normalizePath<T>(path: T, workspace: string) {
  if (!isString(path)) {
    return path;
  }
  return nodePath.resolve(workspace, path);
}

// Output-wide `override.zod` keys, rejected with a warning on operation/tag
// overrides. `operationZodOverrideKeys` (from `@orval/core`) holds the
// supported complement; the `satisfies` clause plus the assertion below force
// every `ZodOptions` key onto exactly one of the two lists.
const unsupportedZodKeys = [
  'version',
  'variant',
  'dateTimeOptions',
  'timeOptions',
  'generateEachHttpStatus',
  'generateReusableSchemas',
  'generateMeta',
  'generateDiscriminatedUnion',
  'generateXor',
  'unsupported',
  'exactOptional',
] as const satisfies readonly Exclude<
  keyof ZodOptions,
  OperationZodOverrideKey
>[];

type UnlistedZodKey = Exclude<
  keyof ZodOptions,
  OperationZodOverrideKey | (typeof unsupportedZodKeys)[number]
>;
true satisfies UnlistedZodKey extends never ? true : never;

const supportedZodKeysLabel = `${operationZodOverrideKeys
  .slice(0, -1)
  .join(', ')}, and ${operationZodOverrideKeys.at(-1)}`;

const unsupportedHonoKeys = [
  'handlers',
  'compositeRoute',
  'validator',
  'validatorOutputPath',
] as const satisfies readonly Exclude<
  keyof HonoOptions,
  keyof OperationHonoOptions
>[];

type UnlistedHonoKey = Exclude<
  keyof HonoOptions,
  keyof OperationHonoOptions | (typeof unsupportedHonoKeys)[number]
>;
true satisfies UnlistedHonoKey extends never ? true : never;

const tagBucketModes = new Set<OutputMode>([
  OutputMode.TAGS,
  OutputMode.TAGS_SPLIT,
  OutputMode.TAGS_OPERATIONS,
  OutputMode.TAGS_OPERATIONS_SPLIT,
]);

// An explicitly undefined key is unset, so it must not replace the global value
// when the override is merged over it.
function withoutUndefined<T extends object>(options: T): T {
  return Object.fromEntries(
    Object.entries(options)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [
        key,
        isObject(value) ? withoutUndefined(value) : value,
      ]),
  ) as T;
}

function withoutReusableSchemasFlag<T extends object>(
  options: T,
): Omit<T, 'generateReusableSchemas'> {
  const { generateReusableSchemas: _ignored, ...rest } = {
    generateReusableSchemas: undefined,
    ...withoutUndefined(options),
  };
  return rest;
}

function withoutUnsupportedMode<T extends object>(
  options: T,
): Omit<T, 'unsupported'> {
  const { unsupported: _ignored, ...rest } = {
    unsupported: undefined,
    ...options,
  };
  return rest;
}

function isReusableSchemasFlagSet(options: object): boolean {
  return (
    'generateReusableSchemas' in options &&
    options.generateReusableSchemas !== undefined
  );
}

/**
 * Expands the `runtimeValidation` shorthand of an operation or tag. An omitted
 * strategy stays unset, so the deep merge keeps the output-level one.
 */
export function normalizeOperationFetchOptions({
  runtimeValidation,
  ...rest
}: FetchOptions): NormalizedOperationOptions['fetch'] {
  if (runtimeValidation === undefined) return rest;
  return {
    ...rest,
    runtimeValidation:
      typeof runtimeValidation === 'boolean'
        ? { enabled: runtimeValidation }
        : { enabled: true, ...withoutUndefined(runtimeValidation) },
  };
}

function normalizeOperationsAndTags(
  operationsOrTags: Record<string, OperationOptions>,
  workspace: string,
  global: {
    query: NormalizedQueryOptions;
    angularProvideIn?: AngularOptions['provideIn'];
  },
  source: 'operations' | 'tags',
  resolveTsconfigPath?: TsconfigPathsResolver,
): Record<string, NormalizedOperationOptions> {
  return Object.fromEntries(
    Object.entries(operationsOrTags).map(
      ([
        key,
        {
          transformer,
          mutator,
          formData,
          formUrlEncoded,
          paramsSerializer,
          paramsFilter,
          query,
          angular,
          zod,
          effect,
          valibot,
          hono,
          fetch,
          ...operationRest
        },
      ]) => {
        // Output-wide only, so absent from the operation options type.
        const { modelTypeChecks, ...rest } =
          operationRest as typeof operationRest & {
            modelTypeChecks?: unknown;
          };
        const unsupportedOperationZodKeys =
          zod &&
          unsupportedZodKeys.filter(
            (unsupportedKey) =>
              (zod as Record<string, unknown>)[unsupportedKey] !== undefined,
          );

        if (unsupportedOperationZodKeys && unsupportedOperationZodKeys.length) {
          const fieldLabel =
            unsupportedOperationZodKeys.length === 1 ? 'field' : 'fields';
          const unsupportedFields = unsupportedOperationZodKeys
            .map((unsupportedKey) => `zod.${unsupportedKey}`)
            .join(', ');

          logger.warn(
            `override.${source}.${key}.zod only supports ${supportedZodKeysLabel}. Ignoring unsupported ${fieldLabel}: ${unsupportedFields}.`,
          );
        }

        // Only emit a normalized zod object when the entry actually carries a
        // supported operation-level field. Otherwise an unsupported-only entry
        // (e.g. `{ version: 3 }`) would inject default strict/generate/coerce
        // values that override global `override.zod.*` during downstream merges,
        // contradicting the "ignored" warning above.
        const hasSupportedOperationZodConfig =
          !!zod &&
          operationZodOverrideKeys.some(
            (supportedKey) => zod[supportedKey] !== undefined,
          );

        if (effect && isReusableSchemasFlagSet(effect)) {
          logger.warn(
            `override.${source}.${key}.effect.generateReusableSchemas is not supported - it is output-wide and configured via \`override.effect.generateReusableSchemas\`. Ignoring.`,
          );
        }

        if (valibot && isReusableSchemasFlagSet(valibot)) {
          logger.warn(
            `override.${source}.${key}.valibot.generateReusableSchemas is not supported - it is output-wide and configured via \`override.valibot.generateReusableSchemas\`. Ignoring.`,
          );
        }

        if (
          valibot &&
          'unsupported' in valibot &&
          valibot.unsupported !== undefined
        ) {
          logger.warn(
            `override.${source}.${key}.valibot.unsupported is not supported - it is output-wide and configured via \`override.valibot.unsupported\`. Ignoring.`,
          );
        }

        if (modelTypeChecks !== undefined) {
          logger.warn(
            `override.${source}.${key}.modelTypeChecks is not supported - it is output-wide and configured via \`override.modelTypeChecks\`. Ignoring.`,
          );
        }

        if (angular?.baseUrl) {
          logger.warn(
            `override.${source}.${key}.angular.baseUrl is not supported — \`baseUrl\` is an output-level concern and is configured via \`override.angular.baseUrl\`. Ignoring.`,
          );
        }

        const unsupportedOperationHonoKeys =
          hono &&
          unsupportedHonoKeys.filter(
            (unsupportedKey) =>
              (hono as Record<string, unknown>)[unsupportedKey] !== undefined,
          );

        if (
          unsupportedOperationHonoKeys &&
          unsupportedOperationHonoKeys.length
        ) {
          const fieldLabel =
            unsupportedOperationHonoKeys.length === 1 ? 'field' : 'fields';
          const unsupportedFields = unsupportedOperationHonoKeys
            .map((unsupportedKey) => `hono.${unsupportedKey}`)
            .join(', ');

          logger.warn(
            `override.${source}.${key}.hono only supports handlerGenerationStrategy. Ignoring unsupported ${fieldLabel}: ${unsupportedFields}.`,
          );
        }

        // The default opts an operation out of `httpResource`. A resource
        // mutator needs the resource function, so it leaves the client unset.
        // Other overrides keep the default: without it, their operations would
        // lose the service method that callers use.
        const client =
          angular?.retrievalClient ??
          angular?.client ??
          (angular?.httpResource?.mutator ? undefined : 'httpClient');

        return [
          key,
          {
            ...rest,
            ...(fetch
              ? {
                  fetch: {
                    ...normalizeOperationFetchOptions(fetch),
                    ...(fetch.jsonReviver
                      ? {
                          jsonReviver: normalizeMutator(
                            workspace,
                            fetch.jsonReviver,
                            resolveTsconfigPath,
                          ),
                        }
                      : {}),
                  },
                }
              : {}),
            ...(angular
              ? {
                  angular: {
                    // Fall back to the output-level value rather than 'root',
                    // so a tag block that omits it keeps the global setting.
                    provideIn:
                      angular.provideIn ?? global.angularProvideIn ?? 'root',
                    ...(client === undefined ? {} : { client }),
                    runtimeValidation: normalizeAngularRuntimeValidation(
                      angular.runtimeValidation,
                    ),
                    queryObjectSerialization:
                      angular.queryObjectSerialization ?? 'spec',
                    // Leave unset when omitted so the deep merge keeps the
                    // output-level value (e.g. a global `false`).
                    ...(angular.observeOverloads === undefined
                      ? {}
                      : { observeOverloads: angular.observeOverloads }),
                    ...(angular.observeMode === undefined
                      ? {}
                      : { observeMode: angular.observeMode }),
                    ...(angular.httpResource
                      ? {
                          httpResource: normalizeAngularHttpResource(
                            angular.httpResource,
                            workspace,
                            resolveTsconfigPath,
                          ),
                        }
                      : {}),
                  },
                }
              : {}),
            ...(query
              ? {
                  query: normalizeQueryOptions(
                    query,
                    workspace,
                    global.query,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
            // oxlint-disable-next-line typescript/no-unnecessary-condition
            ...(hasSupportedOperationZodConfig && zod
              ? {
                  zod: {
                    strict: {
                      param: zod.strict?.param ?? false,
                      query: zod.strict?.query ?? false,
                      header: zod.strict?.header ?? false,
                      body: zod.strict?.body ?? false,
                      response: zod.strict?.response ?? false,
                    },
                    generate: {
                      param: zod.generate?.param ?? true,
                      query: zod.generate?.query ?? true,
                      header: zod.generate?.header ?? true,
                      body: zod.generate?.body ?? true,
                      response: zod.generate?.response ?? true,
                    },
                    coerce: {
                      param: zod.coerce?.param ?? false,
                      query: zod.coerce?.query ?? false,
                      header: zod.coerce?.header ?? false,
                      body: zod.coerce?.body ?? false,
                      response: zod.coerce?.response ?? false,
                    },
                    preprocess: {
                      ...(zod.preprocess?.param
                        ? {
                            param: normalizeMutator(
                              workspace,
                              zod.preprocess.param,
                              resolveTsconfigPath,
                            ),
                          }
                        : {}),
                      ...(zod.preprocess?.query
                        ? {
                            query: normalizeMutator(
                              workspace,
                              zod.preprocess.query,
                              resolveTsconfigPath,
                            ),
                          }
                        : {}),
                      ...(zod.preprocess?.header
                        ? {
                            header: normalizeMutator(
                              workspace,
                              zod.preprocess.header,
                              resolveTsconfigPath,
                            ),
                          }
                        : {}),
                      ...(zod.preprocess?.body
                        ? {
                            body: normalizeMutator(
                              workspace,
                              zod.preprocess.body,
                              resolveTsconfigPath,
                            ),
                          }
                        : {}),
                      ...(zod.preprocess?.response
                        ? {
                            response: normalizeMutator(
                              workspace,
                              zod.preprocess.response,
                              resolveTsconfigPath,
                            ),
                          }
                        : {}),
                    },
                    ...(zod.params
                      ? {
                          params: normalizeMutator(
                            workspace,
                            zod.params,
                            resolveTsconfigPath,
                          ),
                        }
                      : {}),
                    useBrandedTypes: zod.useBrandedTypes ?? false,
                    generateCompanionTypes: zod.generateCompanionTypes ?? false,
                    schemaExtension:
                      zod.schemaExtension === undefined
                        ? undefined
                        : zod.schemaExtension,
                  },
                }
              : {}),
            // Kept partial so the deep merge only overrides what is set. The
            // output-wide reusable schemas flag never travels with it.
            ...(effect ? { effect: withoutReusableSchemasFlag(effect) } : {}),
            ...(valibot
              ? {
                  valibot: withoutUnsupportedMode(
                    withoutReusableSchemasFlag(valibot),
                  ),
                }
              : {}),
            ...(hono?.handlerGenerationStrategy !== undefined
              ? {
                  hono: {
                    handlerGenerationStrategy: hono.handlerGenerationStrategy,
                  },
                }
              : {}),
            ...(transformer
              ? { transformer: normalizePath(transformer, workspace) }
              : {}),
            ...(mutator
              ? {
                  mutator: normalizeMutator(
                    workspace,
                    mutator,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
            ...(formData === undefined
              ? {}
              : {
                  formData: createFormData(
                    workspace,
                    formData,
                    resolveTsconfigPath,
                  ),
                }),
            ...(formUrlEncoded
              ? {
                  formUrlEncoded: isBoolean(formUrlEncoded)
                    ? formUrlEncoded
                    : normalizeMutator(
                        workspace,
                        formUrlEncoded,
                        resolveTsconfigPath,
                      ),
                }
              : {}),
            ...(paramsSerializer
              ? {
                  paramsSerializer: normalizeMutator(
                    workspace,
                    paramsSerializer,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
            ...(paramsFilter
              ? {
                  paramsFilter: normalizeMutator(
                    workspace,
                    paramsFilter,
                    resolveTsconfigPath,
                  ),
                }
              : {}),
          },
        ];
      },
    ),
  );
}

function normalizeOutputMode(mode?: OutputMode): OutputMode {
  if (!mode) {
    return OutputMode.SINGLE;
  }

  if (!Object.values(OutputMode).includes(mode)) {
    logger.warn(`Unknown provided mode => ${mode}`);
    return OutputMode.SINGLE;
  }

  return mode;
}

function normalizeHooks(hooks: HooksOptions): NormalizedHookOptions {
  const keys = Object.keys(hooks) as unknown as Hook[];

  const result: NormalizedHookOptions = {};
  for (const key of keys) {
    if (isString(hooks[key])) {
      result[key] = [hooks[key]] as string[];
    } else if (Array.isArray(hooks[key])) {
      result[key] = hooks[key] as string[];
    } else if (isFunction(hooks[key])) {
      result[key] = [hooks[key]] as HookFunction[];
    } else if (isObject(hooks[key])) {
      result[key] = [hooks[key]] as HookOption[];
    }
  }
  return result;
}

function normalizeHonoOptions(
  hono: HonoOptions = {},
  workspace: string,
): NormalizedHonoOptions {
  return {
    ...(hono.handlers
      ? { handlers: nodePath.resolve(workspace, hono.handlers) }
      : {}),
    handlerGenerationStrategy: hono.handlerGenerationStrategy ?? 'smart',
    compositeRoute: hono.compositeRoute
      ? nodePath.resolve(workspace, hono.compositeRoute)
      : '',
    validator: hono.validator ?? true,
    validatorOutputPath: hono.validatorOutputPath
      ? nodePath.resolve(workspace, hono.validatorOutputPath)
      : '',
  };
}

function normalizeMcpModuleOptions(
  module: McpServerOptions | McpHandlerOptions,
  workspace: string,
): NormalizedMcpServerOptions | NormalizedMcpHandlerOptions {
  return {
    path: nodePath.resolve(workspace, module.path),
    name: module.name,
    default: module.default ?? !module.name,
  };
}

function normalizeMcpOptions(
  mcp: McpOptions = {},
  workspace: string,
): NormalizedMcpOptions {
  const generateServer = mcp.generateServer ?? true;

  // Only `server.ts` calls the custom server, so it would be silently ignored.
  if (!generateServer && mcp.server) {
    throw new Error(
      'override.mcp.server cannot be combined with override.mcp.generateServer: false, because the custom server is called from the generated server file.',
    );
  }

  return {
    generateServer,
    ...(mcp.server && {
      server: normalizeMcpModuleOptions(mcp.server, workspace),
    }),
    ...(mcp.handler && {
      handler: normalizeMcpModuleOptions(mcp.handler, workspace),
    }),
    ...(mcp.cacheHints && { cacheHints: mcp.cacheHints }),
    ...(mcp.skills && {
      skills: {
        path: nodePath.resolve(workspace, mcp.skills.path),
        prefix: mcp.skills.prefix,
        cacheHint: mcp.skills.cacheHint,
      },
    }),
  };
}

function normalizeJSDocOptions(
  jsdoc: JsDocOptions = {},
): NormalizedJsDocOptions {
  return {
    ...jsdoc,
  };
}

function normalizeQueryOptions(
  queryOptions: QueryOptions = {},
  outputWorkspace: string,
  globalOptions: NormalizedQueryOptions = {},
  resolveTsconfigPath?: TsconfigPathsResolver,
): NormalizedQueryOptions {
  if (queryOptions.options) {
    logger.warn(
      'Using query options is deprecated and will be removed in a future major release. Please use queryOptions or mutationOptions instead.',
    );
  }

  if (!isNullish(queryOptions.shouldExportQueryKey)) {
    logger.warn(
      'shouldExportQueryKey is deprecated and will be removed in a future major release. Please use shouldExportKeys instead, which also gates the mutation key getters.',
    );
  }

  const shouldExportKeys =
    queryOptions.shouldExportKeys ?? queryOptions.shouldExportQueryKey;

  return {
    ...(isNullish(queryOptions.usePrefetch)
      ? {}
      : { usePrefetch: queryOptions.usePrefetch }),
    ...(isNullish(queryOptions.useInvalidate)
      ? {}
      : { useInvalidate: queryOptions.useInvalidate }),
    ...(isNullish(queryOptions.useSetQueryData)
      ? {}
      : { useSetQueryData: queryOptions.useSetQueryData }),
    ...(isNullish(queryOptions.useGetQueryData)
      ? {}
      : { useGetQueryData: queryOptions.useGetQueryData }),
    ...(isNullish(queryOptions.useSkipToken)
      ? {}
      : { useSkipToken: queryOptions.useSkipToken }),
    // Only explicit fields: tag and operation overrides inherit through the
    // output → tag → operation deep merge, so copying `globalOptions.docs`
    // here would let the output value override a tag-level setting.
    ...(isNullish(queryOptions.docs?.route)
      ? {}
      : { docs: { route: queryOptions.docs.route } }),
    ...(isNullish(queryOptions.streamedQuery?.refetchMode)
      ? {}
      : {
          streamedQuery: {
            refetchMode: queryOptions.streamedQuery.refetchMode,
          },
        }),
    ...(isNullish(queryOptions.isQuery)
      ? {}
      : { isQuery: queryOptions.isQuery }),
    ...(isNullish(queryOptions.useQuery)
      ? {}
      : { useQuery: queryOptions.useQuery }),
    ...(isNullish(queryOptions.useSuspenseQuery)
      ? {}
      : { useSuspenseQuery: queryOptions.useSuspenseQuery }),
    ...(isNullish(queryOptions.useMutation)
      ? {}
      : { useMutation: queryOptions.useMutation }),
    ...(isNullish(queryOptions.useInfinite)
      ? {}
      : { useInfinite: queryOptions.useInfinite }),
    ...(isNullish(queryOptions.useSuspenseInfiniteQuery)
      ? {}
      : { useSuspenseInfiniteQuery: queryOptions.useSuspenseInfiniteQuery }),
    ...(queryOptions.useInfiniteQueryParam
      ? { useInfiniteQueryParam: queryOptions.useInfiniteQueryParam }
      : {}),
    ...(queryOptions.useInfiniteQueryParamLocation
      ? {
          useInfiniteQueryParamLocation:
            queryOptions.useInfiniteQueryParamLocation,
        }
      : {}),
    ...(queryOptions.options ? { options: queryOptions.options } : {}),
    ...(globalOptions.queryKey
      ? {
          queryKey: globalOptions.queryKey,
        }
      : {}),
    ...(queryOptions.queryKey
      ? {
          queryKey: normalizeMutator(
            outputWorkspace,
            queryOptions.queryKey,
            resolveTsconfigPath,
          ),
        }
      : {}),
    ...(globalOptions.queryOptions
      ? {
          queryOptions: globalOptions.queryOptions,
        }
      : {}),
    ...(queryOptions.queryOptions
      ? {
          queryOptions: normalizeMutator(
            outputWorkspace,
            queryOptions.queryOptions,
            resolveTsconfigPath,
          ),
        }
      : {}),
    ...(globalOptions.mutationOptions
      ? {
          mutationOptions: globalOptions.mutationOptions,
        }
      : {}),
    ...(queryOptions.mutationOptions
      ? {
          mutationOptions: normalizeMutator(
            outputWorkspace,
            queryOptions.mutationOptions,
            resolveTsconfigPath,
          ),
        }
      : {}),
    ...(isNullish(globalOptions.shouldExportKeys)
      ? {}
      : {
          shouldExportKeys: globalOptions.shouldExportKeys,
        }),
    ...(isNullish(shouldExportKeys) ? {} : { shouldExportKeys }),
    ...(isNullish(globalOptions.shouldFilterQueryKey)
      ? {}
      : {
          shouldFilterQueryKey: globalOptions.shouldFilterQueryKey,
        }),
    ...(isNullish(queryOptions.shouldFilterQueryKey)
      ? {}
      : { shouldFilterQueryKey: queryOptions.shouldFilterQueryKey }),
    ...(isNullish(globalOptions.queryKeyFilter)
      ? {}
      : {
          queryKeyFilter: globalOptions.queryKeyFilter,
        }),
    ...(isNullish(queryOptions.queryKeyFilter)
      ? {}
      : { queryKeyFilter: queryOptions.queryKeyFilter }),
    ...(isNullish(globalOptions.shouldExportHttpClient)
      ? {}
      : {
          shouldExportHttpClient: globalOptions.shouldExportHttpClient,
        }),
    ...(isNullish(queryOptions.shouldExportHttpClient)
      ? {}
      : { shouldExportHttpClient: queryOptions.shouldExportHttpClient }),
    ...(isNullish(globalOptions.shouldExportMutatorHooks)
      ? {}
      : {
          shouldExportMutatorHooks: globalOptions.shouldExportMutatorHooks,
        }),
    ...(isNullish(queryOptions.shouldExportMutatorHooks)
      ? {}
      : { shouldExportMutatorHooks: queryOptions.shouldExportMutatorHooks }),
    ...(isNullish(globalOptions.shouldSplitQueryKey)
      ? {}
      : {
          shouldSplitQueryKey: globalOptions.shouldSplitQueryKey,
        }),
    ...(isNullish(queryOptions.shouldSplitQueryKey)
      ? {}
      : { shouldSplitQueryKey: queryOptions.shouldSplitQueryKey }),
    ...(isNullish(queryOptions.mutationBodyAsData)
      ? {}
      : { mutationBodyAsData: queryOptions.mutationBodyAsData }),
    ...(isNullish(globalOptions.signal)
      ? {}
      : {
          signal: globalOptions.signal,
        }),
    ...(isNullish(globalOptions.useOperationIdAsQueryKey)
      ? {}
      : {
          useOperationIdAsQueryKey: globalOptions.useOperationIdAsQueryKey,
        }),
    ...(isNullish(queryOptions.useOperationIdAsQueryKey)
      ? {}
      : { useOperationIdAsQueryKey: queryOptions.useOperationIdAsQueryKey }),
    ...(isNullish(queryOptions.queryKeyHeaders)
      ? {}
      : { queryKeyHeaders: queryOptions.queryKeyHeaders }),
    ...(isNullish(globalOptions.signal)
      ? {}
      : {
          signal: globalOptions.signal,
        }),
    ...(isNullish(queryOptions.signal) ? {} : { signal: queryOptions.signal }),
    ...(isNullish(globalOptions.version)
      ? {}
      : {
          version: globalOptions.version,
        }),
    ...(isNullish(queryOptions.version)
      ? {}
      : { version: queryOptions.version }),
    ...(queryOptions.mutationInvalidates
      ? { mutationInvalidates: queryOptions.mutationInvalidates }
      : {}),
    // `globalOptions` is already a NormalizedQueryOptions, so an inherited value
    // is preserved as-is; only a per-operation/per-tag raw override is normalized.
    runtimeValidation: isNullish(queryOptions.runtimeValidation)
      ? (globalOptions.runtimeValidation ??
        normalizeRuntimeValidation(undefined))
      : normalizeRuntimeValidation(queryOptions.runtimeValidation),
  };
}

export function getDefaultFilesHeader({
  title,
  description,
  version,
}: {
  title?: string;
  description?: string;
  version?: string;
} = {}) {
  return [
    `Generated by ${pkg.name} 🍺`,
    `Do not edit manually.`,
    ...(title ? [title] : []),
    ...(description ? [description] : []),
    ...(version ? [`OpenAPI spec version: ${version}`] : []),
  ];
}
