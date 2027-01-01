import type { allLocales } from '@faker-js/faker';
import type {
  CacheHint as McpSdkCacheHint,
  McpServerOptions as McpSdkServerOptions,
} from '@modelcontextprotocol/server';

// Type-only, so it is erased: no runtime `types` -> `constants` cycle.
import type { OPERATION_METHODS } from './constants';
// Type-only, so it is erased: no runtime `types` -> `writers` dependency.
import type { SchemaOutputPlan } from './writers/schema-output-plan';

export const SupportedFormatter = {
  PRETTIER: 'prettier',
  BIOME: 'biome',
  OXFMT: 'oxfmt',
} as const;

export type SupportedFormatter =
  (typeof SupportedFormatter)[keyof typeof SupportedFormatter];

export interface Options {
  output?: string | OutputOptions;
  input?: string | string[] | InputOptions;
  hooks?: Partial<HooksOptions>;
}

/** Structured payload delivered to an {@link OrvalReporter}. */
export interface OrvalReportEvent {
  message: string;
  packageName: string;
  projectName?: string;
}

/**
 * Receives generation diagnostics. Selection is ambient (via `withReporter` /
 * `setProjectName`), not part of `orval.config.ts`.
 */
export interface OrvalReporter {
  info(event: OrvalReportEvent): void;
  warn(event: OrvalReportEvent): void;
  error(event: OrvalReportEvent): void;
  verbose(event: OrvalReportEvent): void;
  debug(event: OrvalReportEvent): void;
}

/** Package-bound logger that emits {@link OrvalReportEvent}s. */
export interface OrvalLogger {
  info(message: string): void;
  warn(err: unknown, tag?: string): void;
  error(err: unknown, tag?: string): void;
  verbose(message: string): void;
  debug(message: string): void;
}

export type OptionsFn = () => Options | Promise<Options>;
export type OptionsExport = Options | Promise<Options> | OptionsFn;

export interface Config {
  /**
   * Log verbosity for every project in this file.
   *
   * Not a project name. CLI `--log-level`, `--verbose`, and `--quiet` override it.
   */
  logLevel?: LogLevel;
  /**
   * Fail generation when warnings are emitted, for every project in this file.
   *
   * Not a project name. The CLI `--fail-on-warnings` flag and the
   * programmatic `failOnWarnings` option override it.
   */
  failOnWarnings?: boolean;
  [projectName: string]: OptionsExport | LogLevel | boolean | undefined;
}
export type ConfigFn = () => Config | Promise<Config>;

export type ConfigExternal = Config | Promise<Config> | ConfigFn;

export type NormalizedConfig = Record<string, NormalizedOptions | undefined>;

export interface NormalizedOptions {
  output: NormalizedOutputOptions;
  input: NormalizedInputOptions;
  hooks: NormalizedHookOptions;
}

export interface NormalizedOutputOptions {
  workspace?: string;
  workspaceExports?: WorkspaceExportsFn;
  target: string;
  schemas?: string | NormalizedSchemaOptions;
  operationSchemas?: string;
  namingConvention: NamingConvention;
  fileExtension: string;
  /**
   * File extension for schema artifacts (TS types or Zod schemas) under
   * `schemas:`. Defaults to `.zod.ts` when the output is Zod schemas
   * (`schemas: { type: 'zod' }` or `client: 'zod'` + `generateReusableSchemas`),
   * otherwise `.ts`. A user-set `output.fileExtension` always wins.
   */
  schemaFileExtension: string;
  mode: OutputMode;
  // Always normalized to an object form; an empty `generators` array means
  // no mocks are emitted.
  mock: NormalizedMocksConfig;
  override: NormalizedOverrideOutput;
  client: OutputClient | OutputClientFunc;
  httpClient: OutputHttpClient;
  clean: boolean | string[];
  docs: boolean | OutputDocsOptions;
  formatter?: SupportedFormatter;
  tsconfig?: Tsconfig;
  packageJson?: PackageJson;
  headers: boolean;
  indexFiles: boolean;
  baseUrl?: string | BaseUrlFromSpec | BaseUrlFromConstant | BaseUrlRuntime;
  allParamsOptional: boolean;
  urlEncodeParameters: boolean;
  unionAddMissingProperties: boolean;
  optionsParamRequired: boolean;
  propertySortOrder: PropertySortOrder;
  factoryMethods?: NormalizedFactoryMethodsOptions;
  tagsSplitDeduplication: boolean;
  commonTypesFileName: string;
  operationManifest?: NormalizedOperationManifestOptions;
  contentMapper?: NormalizedContentMapperOptions;
}

export interface NormalizedContentMapperOptions {
  schemas: boolean;
  /** The client is served by the content mapper instead of being written. */
  client: boolean;
  /** The mocks are served by the content mapper instead of being written. */
  mock: boolean;
  /** Absolute path of the spec file that the content mapper serves. */
  specPath: string;
  /** Absolute directory that the content mapper's output is written to. */
  debugOutputPath?: string;
}

export interface NormalizedOperationManifestOptions {
  /** Absolute path of the manifest file. Unset: next to the target. */
  path?: string;
  types: boolean;
  responsesByStatus?: boolean;
  requestHeaders?: boolean;
}

export interface NormalizedParamsSerializerOptions {
  qs?: Record<string, unknown>;
}

/**
 * Controls how readonly properties are treated when a schema is reused as a request body.
 *
 * Best practice:
 * - `strip` (default): recommended for most OpenAPI specs, because `readOnly`
 *   properties are response-oriented and generally should not constrain request
 *   payload authoring.
 * - `preserve`: use when your schema intentionally models immutable request DTOs
 *   and you want generated request-body types to keep readonly modifiers.
 *
 * Note: this applies to request bodies regardless of the generated client style
 * (`httpClient`, `httpResource`, etc.). `httpResource` still issues request
 * payloads, so the same OpenAPI guidance applies.
 *
 * If we later want a stricter OpenAPI-aligned mode that omits `readOnly`
 * properties from request bodies entirely, that should be introduced as a new
 * explicit mode rather than overloading `preserve`.
 */
export type ReadonlyRequestBodiesMode = 'strip' | 'preserve';

export interface NormalizedOverrideOutput {
  title?: (title: string) => string;
  transformer?: OutputTransformer;
  mutator?: NormalizedMutator;
  mutatorForOperation?: (
    operation: MutatorOperation,
  ) => NormalizedMutator | undefined;
  operations: Record<string, NormalizedOperationOptions | undefined>;
  tags: Record<string, NormalizedOperationOptions | undefined>;
  mock?: OverrideMockOptions;
  contentType?: OverrideOutputContentType;
  header: false | ((info: OpenApiInfoObject) => string[] | string);
  formData: NormalizedFormDataType<NormalizedMutator>;
  formUrlEncoded: boolean | NormalizedMutator;
  paramsSerializer?: NormalizedMutator;
  paramsSerializerOptions?: NormalizedParamsSerializerOptions;
  paramsFilter?: NormalizedMutator;
  namingConvention: {
    enum?: NamingConvention;
    properties?: NamingConvention;
  };
  components: {
    schemas: {
      prefix: string;
      suffix: string;
      itemPrefix: string;
      itemSuffix: string;
    };
    responses: {
      prefix: string;
      suffix: string;
    };
    parameters: {
      prefix: string;
      suffix: string;
    };
    requestBodies: {
      prefix: string;
      suffix: string;
    };
  };
  hono: NormalizedHonoOptions;
  mcp: NormalizedMcpOptions;
  query: NormalizedQueryOptions;
  angular: NormalizedAngularOptions;
  swr: SwrOptions;
  zod: NormalizedZodOptions;
  effect: NormalizedEffectOptions;
  valibot: NormalizedValibotOptions;
  axios: NormalizedAxiosOptions;
  fetch: NormalizedFetchOptions;
  operationName?: (
    operation: OpenApiOperationObject,
    route: string,
    verb: Verbs,
  ) => string | [string, string];

  requestOptions: Record<string, unknown> | boolean;
  /** Request options callers cannot override; see the `requestOptions` docs. */
  lockedRequestOptions?: Record<string, unknown>;
  useDates?: boolean;
  useDatesTransform?: boolean;
  formatType?: NormalizedFormatTypeMap;
  modelTypeChecks?: NormalizedModelTypeChecksOptions;
  useTypeOverInterfaces?: boolean;
  useDeprecatedOperations?: boolean;
  useBigInt?: boolean;
  useBrandedTypes?: boolean;
  useNamedParameters?: boolean;
  enumGenerationType: EnumGeneration;
  suppressReadonlyModifier?: boolean;
  /** Emit readonly properties and default arrays and tuples to readonly. @default false */
  useReadonly?: boolean;
  /** Emit readonly array and tuple types for schemas. Defaults to `useReadonly`. */
  useReadonlyArrays?: boolean;
  /**
   * Controls how readonly properties are handled for generated request-body types.
   *
   * Prefer `strip` for most OpenAPI specs because `readOnly` fields are
   * response-oriented. Use `preserve` only when your request DTOs are
   * intentionally immutable and should remain readonly in generated types.
   */
  preserveReadonlyRequestBodies?: ReadonlyRequestBodiesMode;
  /**
   * When enabled, operations with multiple request body content-types
   * (e.g. both `multipart/form-data` and `application/json`) will generate
   * separate functions for each content type instead of a single function
   * with a union type parameter.
   *
   * @example
   * // With splitByContentType: true
   * updateProfileWithFormData(body: FormDataType) => { ... }
   * updateProfileWithJson(body: JsonType) => { ... }
   *
   * // With splitByContentType: false (default)
   * updateProfile(body: FormDataType | JsonType) => { ... }
   *
   * @default false
   */
  splitByContentType: boolean;
  jsDoc: NormalizedJsDocOptions;
  aliasCombinedTypes: boolean;
  /**
   * When enabled, optional properties will be typed as `T | null` instead of just `T`.
   * @default false
   */
  useNullForOptional?: boolean;
  /**
   * When enabled, the zod, valibot or effect schema of the response is passed
   * to the custom mutator as an extra `schema` option, so the mutator can
   * validate the response itself.
   *
   * Requires `schemas: { type: 'zod' | 'valibot' | 'effect' }` and runtime
   * validation enabled for the client (e.g. `override.fetch.runtimeValidation`).
   *
   * @default false
   */
  includeSchemaInArguments?: boolean;
  /**
   * @deprecated Renamed to `includeSchemaInArguments`. Holds the same resolved
   * value so existing plugins keep working until it is removed.
   */
  includeZodSchemaInArguments: boolean;
}

export interface NormalizedMutator {
  path: string;
  resolvedPath?: string;
  name?: string;
  default: boolean;
  alias?: Record<string, string>;
  external?: string[];
  extension?: string;
  useHooks?: boolean;
  inferred?: boolean;
}

export interface NormalizedOperationOptions {
  transformer?: OutputTransformer;
  mutator?: NormalizedMutator;
  mock?: {
    data?: MockData;
    properties?: MockProperties;
  };
  contentType?: OverrideOutputContentType;
  splitByContentType?: boolean;
  query?: NormalizedQueryOptions;
  angular?: NormalizedAngularOptions;
  swr?: SwrOptions;
  zod?: NormalizedOperationZodOptions;
  effect?: OperationEffectOptions;
  valibot?: OperationValibotOptions;
  hono?: OperationHonoOptions;
  operationName?: (
    operation: OpenApiOperationObject,
    route: string,
    verb: Verbs,
  ) => string | [string, string];
  axios?: AxiosOptions;
  fetch?: Omit<FetchOptions, 'runtimeValidation'> & {
    // Partial: the deep merge fills the rest from the output-level value.
    runtimeValidation?: Partial<NormalizedRuntimeValidation>;
  };
  formData?: NormalizedFormDataType<NormalizedMutator>;
  formUrlEncoded?: boolean | NormalizedMutator;
  paramsSerializer?: NormalizedMutator;
  paramsFilter?: NormalizedMutator;
  requestOptions?: object | boolean;
  /** Request options callers cannot override; see the `requestOptions` docs. */
  lockedRequestOptions?: Record<string, unknown>;
}

export type ExternalRefNamingStrategy = 'default' | 'always';

export interface InputParserOptions {
  headers?: {
    domains: string[];
    headers: Record<string, string>;
  }[];
  /**
   * Optional Scalar bundler callback used to create external document keys.
   */
  compress?: (value: string) => Promise<string> | string;
  externalRefs?: {
    /**
     * External `$ref` document targets to allow. Each entry should be the
     * document part of the `$ref` (without the `#/...` fragment). File paths
     * are relative to the spec file. Use `['*']` to allow all external refs.
     *
     * @default []
     */
    allow?: string[];
    /**
     * Controls how schemas imported from external documents are named.
     *
     * @default 'default'
     */
    strategy?: ExternalRefNamingStrategy;
    // TODO: add `deny?: string[]` when users need "allow all except X"
  };
}

export interface NormalizedInputOptions {
  target: string | OpenApiDocument;
  override: OverrideInput;
  unsafeDisableValidation: boolean;
  filters?: InputFiltersOptions;
  parserOptions?: InputParserOptions;
}

export type OutputClientFunc = (
  clients: GeneratorClients,
) => ClientGeneratorsBuilder;

/**
 * A server URL variable whose value is a runtime JavaScript expression
 * (e.g. `process.env.API_TOKEN`) instead of a static string. The expression
 * is embedded as a `${...}` interpolation in the generated URL template
 * literal, so the value is resolved at request time (#3734).
 */
export interface VariableRuntimeValue {
  runtime: string;
}

export interface BaseUrlFromSpec {
  getBaseUrlFromSpecification: true;
  variables?: Record<string, string | VariableRuntimeValue>;
  index?: number;
  baseUrl?: never;
}

export interface BaseUrlFromConstant {
  getBaseUrlFromSpecification: false;
  variables?: never;
  index?: never;
  baseUrl: string;
}

/**
 * Embed a runtime JavaScript expression into generated URL template literals
 * (e.g. `process.env.API_BASE_URL`) so the same build can target different hosts at runtime.
 */
export interface BaseUrlRuntime {
  runtime: string;
  /** Named imports for symbols used in `runtime` (e.g. `{ name: 'apiBase', importPath: '../config' }`). */
  imports?: GeneratorImport[];
  getBaseUrlFromSpecification?: never;
  baseUrl?: never;
}

/**
 * Opt-in config for `override.angular.baseUrl`: composes a runtime base URL
 * for a generated Angular output via Angular DI (an `InjectionToken`) rather
 * than baking a static prefix into every route at generation time.
 *
 * Angular-client only; mutually exclusive with the top-level `output.baseUrl`
 * (which bakes a prefix into every generated route string for ALL clients).
 * `apiId` is required and explicit — never derived from the spec — so the
 * generated identifiers (`<API_ID>_BASE_URL`, `provide<Api>BaseUrl`, ...) are
 * stable across regenerations and collision-free when multiple outputs are
 * generated into the same app.
 */
export interface AngularBaseUrlOptions {
  /** Explicit, stable identifier for this API, used to derive all generated DI token/helper names. Must match `/^[A-Za-z][A-Za-z0-9_-]*$/`. */
  apiId: string;
  /** Index into the specification's `servers` array to embed as the default fallback URL. Defaults to `0`. */
  index?: number;
  /** Values for any `{variable}` placeholders in the selected server URL. */
  variables?: Record<string, string | VariableRuntimeValue>;
}

export const PropertySortOrder = {
  ALPHABETICAL: 'Alphabetical',
  SPECIFICATION: 'Specification',
} as const;

export type PropertySortOrder =
  (typeof PropertySortOrder)[keyof typeof PropertySortOrder];

export const NamingConvention = {
  CAMEL_CASE: 'camelCase',
  PASCAL_CASE: 'PascalCase',
  SNAKE_CASE: 'snake_case',
  KEBAB_CASE: 'kebab-case',
} as const;

export type NamingConvention =
  (typeof NamingConvention)[keyof typeof NamingConvention];

export const EnumGeneration = {
  CONST: 'const',
  ENUM: 'enum',
  UNION: 'union',
} as const;

export type EnumGeneration =
  (typeof EnumGeneration)[keyof typeof EnumGeneration];

export type SchemaGenerationType = 'typescript' | 'zod' | 'valibot' | 'effect';

export type GeneratedSchemaKind = 'enum' | 'schema';

export type FactoryMethodsMode = 'single' | 'split' | 'single-split';

export interface FactoryMethodsOptions {
  functionNamePrefix?: string;
  mode?: FactoryMethodsMode;
  outputDirectory?: string;
  includeOptionalProperty?: boolean;
}

export interface NormalizedFactoryMethodsOptions {
  functionNamePrefix: string;
  mode: FactoryMethodsMode;
  outputDirectory: string;
  includeOptionalProperty: boolean;
}

export interface SchemaOptions {
  /**
   * Output path for schemas. A directory in split mode; in `mode: 'single'`
   * the path may name the schema module file directly.
   */
  path: string;
  /**
   * `'single'` writes every schema (TypeScript types or Zod schemas) to one
   * module — `<path>/index<schemaFileExtension>`, or `path` itself when it
   * names a file — instead of one file per schema. Independent of
   * `output.mode`, which only arranges client files.
   *
   * @default 'split'
   */
  mode?: 'split' | 'single';
  type?: SchemaGenerationType;
  importPath?: string;
  routes?: SchemaRouteOptions;
  /**
   * When `true`, schemas are organized into per-tag subdirectories instead of
   * a single flat directory. Schemas referenced by multiple tags remain at the
   * root of the schema directory.
   *
   * @default false
   */
  splitByTags?: boolean;
}

export interface SchemaRouteOptions {
  default: string;
  enum?: string;
}

export interface NormalizedSchemaOptions {
  path: string;
  mode?: 'split' | 'single';
  type: SchemaGenerationType;
  importPath?: string;
  splitByTags: boolean;
  routes?: SchemaRouteOptions;
}

/**
 * Receives the relative module specifiers Orval would re-export from the
 * workspace `index.ts` (e.g. `'./endpoints'`, `'./model'`) and returns the
 * specifiers to write instead. Use it to drop generated exports or to append
 * exports for your own files.
 */
export type WorkspaceExportsFn = (exports: string[]) => string[];

export interface OutputOptions {
  workspace?: string;
  /** Filter or extend the exports written to the workspace `index.ts`. */
  workspaceExports?: WorkspaceExportsFn;
  /** Operation output file. Optional when `schemas` is set: only schemas are generated. */
  target?: string;
  schemas?: string | SchemaOptions | false;
  /**
   * Separate path for operation-derived types (params, bodies, responses).
   * When set, types matching operation patterns (e.g., *Params, *Body) are written here
   * while regular schema types remain in the `schemas` path.
   */
  operationSchemas?: string;
  namingConvention?: NamingConvention;
  fileExtension?: string;
  /**
   * Optional file extension applied only to schema artifacts (TS types or
   * Zod schemas), under `schemas:` or in the `<target>.schemas` file written
   * without it. Takes precedence over `fileExtension` for schema files. Defaults to `.zod.ts` when the output is Zod schemas
   * (`schemas: { type: 'zod' }` or `client: 'zod'` + `generateReusableSchemas`),
   * otherwise mirrors `fileExtension`.
   */
  schemaFileExtension?: string;
  mode?: OutputMode;
  // Mocks config. Accepts:
  // - `true` shorthand: emits both msw + faker with defaults
  // - OutputMocksConfig object with `generators` array and optional `indexMockFiles`
  // - ClientMockBuilder function for advanced custom generators
  mock?: OutputMocksOption;
  override?: OverrideOutput;
  client?: OutputClient | OutputClientFunc;
  httpClient?: OutputHttpClient;
  clean?: boolean | string[];
  docs?: boolean | OutputDocsOptions;
  formatter?: SupportedFormatter;
  tsconfig?: string | Tsconfig;
  packageJson?: string;
  headers?: boolean;
  indexFiles?: boolean;
  baseUrl?: string | BaseUrlFromSpec | BaseUrlFromConstant | BaseUrlRuntime;
  allParamsOptional?: boolean;
  urlEncodeParameters?: boolean;
  unionAddMissingProperties?: boolean;
  optionsParamRequired?: boolean;
  propertySortOrder?: PropertySortOrder;
  factoryMethods?: FactoryMethodsOptions;
  tagsSplitDeduplication?: boolean;
  commonTypesFileName?: string;
  /**
   * Write a manifest of every operation: method, path, params, serialization,
   * mock factory and request/response types. `true` writes it to
   * `<target>.operations<ext>`. Omit `target` and set `schemas` to write
   * the manifest and models without a client.
   */
  operationManifest?: boolean | OperationManifestOptions;
  /**
   * Deliver outputs through Orval's TypeScript content mapper instead of
   * writing them as files.
   */
  contentMapper?: ContentMapperOptions;
}

export interface ContentMapperOptions {
  /**
   * Write no model type files. Every generated file imports the models with
   * `import type` from the input spec, which the content mapper serves as a
   * module. Enums default to `union`, as the spec has no runtime values.
   */
  schemas?: boolean;
  /**
   * Write no client file either. The client is imported from the input spec,
   * which serves it with the models as one module: the content mapper serves
   * it to TypeScript, the `orval/vite` plugin to the bundle, and the
   * `orval/bun` plugin to Bun. Requires `schemas`. Supports every client
   * except `angular`, `angular-query` and `hono`.
   * Mocks are still written, beside `output.target`, unless `mock` is set.
   */
  client?: boolean;
  /**
   * Write no mock file either. The mocks that `output.mock` configures are
   * imported from the input spec, in the same module as the client. Requires
   * `client` and `output.mock`. The packages they use, such as `msw` and
   * `@faker-js/faker`, are resolved from the location of the spec.
   */
  mock?: boolean;
  /**
   * Directory to write what the content mapper serves for the spec, so the
   * types TypeScript sees can be checked. Each run writes one file per output
   * the content mapper serves, such as `<spec>.schemas.ts`. Requires an output
   * served by the content mapper, such as `schemas`. Add the directory to
   * `.gitignore`, and do not import from it.
   */
  debugOutputPath?: string;
}

export interface OperationManifestOptions {
  /** File to write. Defaults to `<target>.operations<ext>`, using the schemas path when there is no target. */
  path?: string;
  /** Emit the `OperationTypes` type map. Defaults to `true`. */
  types?: boolean;
  /** Add response payload types by HTTP status to `OperationTypes`. Defaults to `false`. */
  responsesByStatus?: boolean;
  /** Include declared request header types even when `output.headers` is off. Defaults to `false`. */
  requestHeaders?: boolean;
}

export interface InputFiltersOptions {
  mode?: 'include' | 'exclude';
  tags?: (string | RegExp)[];
  schemas?: (string | RegExp)[];
  /**
   * Filter operations by `operationId`. Uses the same `mode` as `tags`; when
   * both are set, an operation must pass both filters.
   */
  operationIds?: (string | RegExp)[];
  /**
   * When `tags` or `operationIds` is set, orval limits the output to only the
   * schemas referenced by the matching operations. Set this to `true` to keep
   * every `#/components/schemas` entry (including unreferenced ones) while
   * still filtering endpoints by `tags` or `operationIds`. The other component sections (`responses`,
   * `parameters`, `requestBodies`) remain pruned to what the matching
   * operations use. Ignored when `schemas` is set.
   *
   * @default false
   */
  includeUnreferencedSchemas?: boolean;
}

export interface InputOptions {
  target: string | string[] | Record<string, unknown> | OpenApiDocument;
  override?: OverrideInput;
  /**
   * Disable OpenAPI spec validation.
   *
   * **Use at your own risk** — code generation with invalid specs is not guaranteed
   * to work and may break in minor updates. Bug reports with validation disabled are
   * not accepted.
   *
   * @default false
   */
  unsafeDisableValidation?: boolean;
  filters?: InputFiltersOptions;
  parserOptions?: InputParserOptions;
}

export const OutputClient = {
  ANGULAR: 'angular',
  ANGULAR_QUERY: 'angular-query',
  AXIOS: 'axios',
  AXIOS_FUNCTIONS: 'axios-functions',
  REACT_QUERY: 'react-query',
  SOLID_START: 'solid-start',
  SOLID_QUERY: 'solid-query',
  SVELTE_QUERY: 'svelte-query',
  VUE_QUERY: 'vue-query',
  SWR: 'swr',
  PINIA_COLADA: 'pinia-colada',
  ZOD: 'zod',
  EFFECT: 'effect',
  VALIBOT: 'valibot',
  HONO: 'hono',
  FETCH: 'fetch',
  MCP: 'mcp',
} as const;

export type OutputClient = (typeof OutputClient)[keyof typeof OutputClient];

export const OutputHttpClient = {
  AXIOS: 'axios',
  FETCH: 'fetch',
  KY: 'ky',
  ANGULAR: 'angular',
} as const;

export type OutputHttpClient =
  (typeof OutputHttpClient)[keyof typeof OutputHttpClient];

export const OutputMode = {
  SINGLE: 'single',
  SPLIT: 'split',
  TAGS: 'tags',
  TAGS_SPLIT: 'tags-split',
  TAGS_OPERATIONS: 'tags-operations',
  TAGS_OPERATIONS_SPLIT: 'tags-operations-split',
} as const;

export type OutputMode = (typeof OutputMode)[keyof typeof OutputMode];

/**
 * Options for the `docs` output. Everything but `configPath` is forwarded to
 * TypeDoc as-is, so any TypeDoc option is accepted.
 *
 * Typed structurally rather than as `Partial<TypeDocOptions>` on purpose:
 * `typedoc` is an optional peer dependency, and importing its types here would
 * leave a `typedoc` import in the published declarations, forcing every
 * consumer to install it to typecheck their config.
 *
 * @see https://typedoc.org/documents/Options.html
 */
export type OutputDocsOptions = {
  /** TypeDoc config file, forwarded to TypeDoc as its `options` path. */
  configPath?: string;
  /** Output directory. */
  out?: string;
  /** TypeDoc theme. Defaults to `markdown`. */
  theme?: string;
  /** TypeDoc plugins. `typedoc-plugin-markdown` is always included. */
  plugin?: string[];
  /** Any other TypeDoc option. */
  [option: string]: unknown;
};

// TODO: add support for other mock types (like cypress or playwright)
export const OutputMockType = {
  MSW: 'msw',
  FAKER: 'faker',
} as const;

export type OutputMockType =
  (typeof OutputMockType)[keyof typeof OutputMockType];

export type PreferredContentType =
  | 'application/json'
  | 'application/xml'
  | 'text/plain'
  | 'text/html'
  | 'application/octet-stream'
  | (string & {});

// Shared by every mock generator.
export interface CommonMockOptions {
  // Use OpenAPI examples to seed mock values where available
  useExamples?: boolean;
  // Generate response factories for every HTTP status defined in the spec
  generateEachHttpStatus?: boolean;
  // Faker locale (controls the `@faker-js/faker/locale/<x>` import path)
  locale?: keyof typeof allLocales;
  // Selects which response schema is mocked when multiple content types exist
  preferredContentType?: string;
  // Emit reusable mock factories for object-like array item schemas found in
  // operation responses (e.g. `getTenantResponseModelDtoMock` for
  // `value: TenantResponseModelDto[]`). Defaults to `false`.
  arrayItems?: boolean;
}

export interface MswMockOptions extends CommonMockOptions {
  type: typeof OutputMockType.MSW;
  // Emit faker responses in MSW handler output, defaults to true. Disable to
  // generate handlers only which require passing in mock responses, falls back
  // to `undefined` if no mock response passed to handler.
  operationResponses?: boolean;
  // Base URL prefix for the generated MSW route matchers
  baseUrl?: string;
  // Response delay before MSW handlers resolve (false disables delay)
  delay?: false | number | (() => number);
  // Execute the `delay` function at runtime rather than build time
  delayFunctionLazyExecute?: boolean;
  // Custom output directory for MSW mock files. Overrides the shared
  // `OutputMocksConfig.path` when set. Only picks where deinlined mock files
  // land; `OutputMocksConfig.inline: true` keeps mocks in the implementation
  // file in `single`/`tags` modes even when this path is set.
  path?: string;
}

export interface FakerMockOptions extends CommonMockOptions {
  type: typeof OutputMockType.FAKER;
  // Emit a consolidated mock factory file for every entry under
  // `components/schemas` (one `get<SchemaName>Mock` per schema). Defaults to
  // `false` — schema factories are opt-in to preserve existing output.
  schemas?: boolean;
  // Package specifier for importing the schema-level faker factories (the
  // `get<SchemaName>Mock` functions emitted when `schemas: true`). When set,
  // it is used verbatim as the schema factory import path instead of appending
  // `/index.faker` to `schemas.importPath`. This lets consumers expose fakers
  // through a dedicated barrel separate from the production type barrel.
  // Requires `schemas.importPath` or `schemasPath` to also be set.
  schemasImportPath?: string;
  // Output directory for the schema-level faker factories file
  // (`index.faker.ts`). Defaults to the `schemas` directory. Set it to keep
  // `@faker-js/faker` out of a schemas package, e.g. to a subdirectory of the
  // faker `path`. Requires `schemas: true` and `output.schemas`.
  schemasPath?: string;
  // Package specifier for the faker group barrel. When set, MSW files import
  // the `get<Op>ResponseMock` factories from it instead of a relative path
  // into the faker directory. Only used in `split` and `tags-split` modes,
  // where MSW and faker are written to separate files.
  importPath?: string;
  // Emit per-operation response mock factories (the historical behavior).
  // Defaults to `true`. Set to `false` together with `schemas: true` to get
  // only the consolidated schema factories.
  operationResponses?: boolean;
  // Custom output directory for faker mock files. Overrides the shared
  // `OutputMocksConfig.path` when set. Only picks where deinlined mock files
  // land; `OutputMocksConfig.inline: true` keeps mocks in the implementation
  // file in `single`/`tags` modes even when this path is set.
  path?: string;
}

export type GlobalMockOptions = MswMockOptions | FakerMockOptions;

// The top-level `mock` key on OutputOptions accepts this object form:
//   mock: {
//     indexMockFiles: true,
//     generators: [
//       { type: OutputMockType.MSW, ... },
//       { type: OutputMockType.FAKER, ... },
//     ],
//   }
export interface OutputMocksConfig {
  // When true, emits one root-level `index.<ext>.ts` per generator entry
  // (e.g. `index.msw.ts` and/or `index.faker.ts`) in `split` and `tags-split`
  // modes. In `tags-split` it re-exports each per-tag mock; in `split` it
  // re-exports the single mock file. Keeps mocks in a dedicated barrel so the
  // models/production barrels never pull them in.
  indexMockFiles?: boolean;
  // Shared output directory for all mock files. Individual generators can
  // override this with their own `path` property. Only affects where the
  // deinlined mock files land; see `inline` for whether they get deinlined
  // at all in `single`/`tags` modes.
  path?: string;
  // In `single` and `tags` modes, mock code is written to separate
  // `.msw.ts` / `.faker.ts` files next to the implementation by default, matching
  // `split` and `tags-split`. Set `inline: true` to opt back into the
  // layout Orval used before this option existed, where mock code is
  // appended to the implementation file. Has no effect in
  // `split`/`tags-split`, which always deinline.
  inline?: boolean;
  // Writes `index.fixtures.ts` next to the faker mock index: typed fixture
  // maps by route (`defineFixtures`) and a resolver (`resolveFixture`) that
  // answers requests with the seeded `get<Op>ResponseMock` factories, the
  // fixtures deep-merged on top. Requires a faker generator and
  // `indexMockFiles: true`.
  fixtures?: boolean;
  generators: (GlobalMockOptions | ClientMockBuilder)[];
}

// Accepts:
//   - boolean shorthand (`mock: true` => both msw + faker with defaults)
//   - OutputMocksConfig (full object form)
//   - ClientMockBuilder (single function-form for advanced users)
export type OutputMocksOption = boolean | OutputMocksConfig | ClientMockBuilder;

// Normalized result of resolving OutputMocksOption. Always an object so the
// rest of the pipeline can iterate `generators` without branching on shape.
export interface NormalizedMocksConfig {
  indexMockFiles: boolean;
  path?: string;
  inline: boolean;
  fixtures?: boolean;
  generators: (GlobalMockOptions | ClientMockBuilder)[];
}

export type OverrideMockOptions = Partial<GlobalMockOptions> & {
  arrayMin?: number;
  arrayMax?: number;
  stringMin?: number;
  stringMax?: number;
  numberMin?: number;
  numberMax?: number;
  required?: boolean; // When true, all properties are required (and thus not optional) in mocks.
  nonNullable?: boolean; // When true, nullable mock values are never wrapped in `arrayElement([value, null])`.
  exactOptional?: boolean; // When true, optional properties are omitted instead of set to `undefined`, for `exactOptionalPropertyTypes`.
  properties?: MockProperties;
  // Scope property overrides to a named schema (e.g. `components/schemas/Apple`),
  // so the same property name can mock differently per schema. Matching rules are
  // identical to `properties` (bare name, `/regex/`, exact `#.path`).
  schemas?: Record<string, { properties: MockProperties }>;
  format?: Record<string, unknown>;
  fractionDigits?: number;
};

export type MockOptions = Omit<
  OverrideMockOptions,
  'properties' | 'schemas'
> & {
  properties?: Record<string, unknown>;
  operations?: Record<string, { properties: Record<string, unknown> }>;
  tags?: Record<string, { properties: Record<string, unknown> }>;
  schemas?: Record<string, { properties: Record<string, unknown> }>;
};

export type MockPropertiesObject = Record<string, unknown>;
export type MockPropertiesObjectFn = (
  specs: OpenApiDocument,
) => MockPropertiesObject;

export type MockProperties = MockPropertiesObject | MockPropertiesObjectFn;

export type MockDataObject = Record<string, unknown>;

export type MockDataObjectFn = (specs: OpenApiDocument) => MockDataObject;

export type MockDataArray = unknown[];

export type MockDataArrayFn = (specs: OpenApiDocument) => MockDataArray;

export type MockData =
  | MockDataObject
  | MockDataObjectFn
  | MockDataArray
  | MockDataArrayFn;

type OutputTransformerFn = (verb: GeneratorVerbOptions) => GeneratorVerbOptions;

type OutputTransformer = string | OutputTransformerFn;

export interface MutatorObject {
  path: string;
  name?: string;
  default?: boolean;
  alias?: Record<string, string>;
  external?: string[];
  extension?: string;
  useHooks?: boolean;
  inferred?: boolean;
}

export type Mutator = string | MutatorObject;

export interface MutatorOperation {
  operationId: string;
  verb: Verbs;
  path: string;
  tags: string[];
  /** Declared responses by status, with response object references resolved. */
  responses: Partial<Record<string, OpenApiResponseObject>>;
}

export interface ParamsSerializerOptions {
  qs?: Record<string, unknown>;
}

export const FormDataArrayHandling = {
  SERIALIZE: 'serialize',
  EXPLODE: 'explode',
  SERIALIZE_WITH_BRACKETS: 'serialize-with-brackets',
} as const;

export type FormDataArrayHandling =
  (typeof FormDataArrayHandling)[keyof typeof FormDataArrayHandling];

export type NormalizedFormDataType<TMutator> =
  | {
      disabled: true;
      mutator?: never;
      arrayHandling: FormDataArrayHandling;
    }
  | {
      disabled: false;
      mutator?: TMutator;
      arrayHandling: FormDataArrayHandling;
    };
export type FormDataType<TMutator> =
  | {
      mutator: TMutator;
      arrayHandling?: FormDataArrayHandling;
    }
  | {
      mutator?: TMutator;
      arrayHandling: FormDataArrayHandling;
    };

export interface OverrideOutput {
  title?: (title: string) => string;
  transformer?: OutputTransformer;
  mutator?: Mutator;
  /** Selects a mutator when no operation or tag override supplies one. */
  mutatorForOperation?: (operation: MutatorOperation) => Mutator | undefined;
  operations?: Record<string, OperationOptions>;
  tags?: Record<string, OperationOptions>;
  mock?: OverrideMockOptions;
  contentType?: OverrideOutputContentType;
  /**
   * The comment block written at the top of each generated file. This is
   * unrelated to `output.headers`, which controls HTTP request header
   * parameters.
   *
   * Pass `false` to omit the block, or a function receiving the spec's
   * {@link OpenApiInfoObject} and returning either one string, used verbatim,
   * or an array of strings, rendered as a JSDoc comment with one line each.
   * Only `title` and `version` are guaranteed to be present on `info`.
   *
   * Any other value, including `true`, falls back to the built-in header, so
   * passing `true` is indistinguishable from omitting the option.
   *
   * @example
   * header: (info) => [
   *   'Generated by orval',
   *   ...(info.description ? [info.description] : []),
   * ]
   */
  header?: boolean | ((info: OpenApiInfoObject) => string[] | string);
  formData?: boolean | Mutator | FormDataType<Mutator>;
  formUrlEncoded?: boolean | Mutator;
  paramsSerializer?: Mutator;
  paramsSerializerOptions?: ParamsSerializerOptions;
  paramsFilter?: Mutator;
  namingConvention?: {
    enum?: NamingConvention;
    /**
     * Naming convention applied to schema property names in generated
     * TypeScript types. The original spec key is still used for `required`
     * matching and runtime serialization; only the emitted property name
     * changes. See issue #2381.
     *
     * Zod schemas keep validating the original keys and rename them in a
     * `.transform()`, so `zod.output` carries the converted names (#4226).
     */
    properties?: NamingConvention;
  };
  components?: {
    schemas?: {
      prefix?: string;
      suffix?: string;
      itemPrefix?: string;
      itemSuffix?: string;
    };
    responses?: {
      prefix?: string;
      suffix?: string;
    };
    parameters?: {
      prefix?: string;
      suffix?: string;
    };
    requestBodies?: {
      prefix?: string;
      suffix?: string;
    };
  };
  hono?: HonoOptions;
  mcp?: McpOptions;
  query?: QueryOptions;
  swr?: SwrOptions;
  angular?: AngularOptions;
  zod?: ZodOptions;
  effect?: EffectOptions;
  valibot?: ValibotOptions;
  operationName?: (
    operation: OpenApiOperationObject,
    route: string,
    verb: Verbs,
  ) => string | [string, string];
  axios?: AxiosOptions;
  fetch?: FetchOptions;

  requestOptions?: Record<string, unknown> | boolean;
  /** Request options callers cannot override; see the `requestOptions` docs. */
  lockedRequestOptions?: Record<string, unknown>;
  useDates?: boolean;
  /**
   * Emit per-operation response deserializers that convert schema-declared
   * `format: date` / `format: date-time` fields to `Date` at runtime.
   * Implies `useDates`. @default false
   */
  useDatesTransform?: boolean;
  formatType?: FormatTypeMap;
  /**
   * Also write a type-only block that fails `tsc` when the output type of a
   * component schema and its model are not assignable both ways. For
   * `client: 'zod'` or `client: 'valibot'`, with that client's
   * `generateReusableSchemas`. It cannot be combined with `useBrandedTypes`,
   * `useNullForOptional` or `enumGenerationType: 'enum'`, nor, for Valibot,
   * with `namingConvention.properties`, which only the models follow, nor with
   * `output.schemas`. Off by default.
   */
  modelTypeChecks?: ModelTypeChecksOptions;
  useTypeOverInterfaces?: boolean;
  useDeprecatedOperations?: boolean;
  useBigInt?: boolean;
  /**
   * Emit `components/schemas` entries that resolve to a primitive as branded
   * aliases (`string & { readonly __orvalBrand: 'UserId' }`). With
   * `schemas.type: 'zod'`, those component schemas get a Zod `.brand('UserId')`
   * instead. @default false
   */
  useBrandedTypes?: boolean;
  useNamedParameters?: boolean;
  enumGenerationType?: EnumGeneration;
  suppressReadonlyModifier?: boolean;
  /** Emit readonly properties and default arrays and tuples to readonly. @default false */
  useReadonly?: boolean;
  /** Emit readonly array and tuple types for schemas. Defaults to `useReadonly`. */
  useReadonlyArrays?: boolean;
  /**
   * Controls how readonly properties are handled for generated request-body types.
   *
   * Prefer `strip` for most OpenAPI specs because `readOnly` fields are
   * response-oriented. Use `preserve` only when your request DTOs are
   * intentionally immutable and should remain readonly in generated types.
   */
  preserveReadonlyRequestBodies?: ReadonlyRequestBodiesMode;
  /**
   * When enabled, operations with multiple request body content-types
   * (e.g. both `multipart/form-data` and `application/json`) will generate
   * separate functions for each content type instead of a single function
   * with a union type parameter.
   *
   * @default false
   */
  splitByContentType?: boolean;
  jsDoc?: JsDocOptions;
  aliasCombinedTypes?: boolean;
  /**
   * When enabled, optional properties will be typed as `T | null` instead of just `T`.
   * @default false
   */
  useNullForOptional?: boolean;
  /**
   * When enabled, the zod, valibot or effect schema of the response is passed
   * to the custom mutator as an extra `schema` option, so the mutator can
   * validate the response itself.
   *
   * Requires `schemas: { type: 'zod' | 'valibot' | 'effect' }` and runtime
   * validation enabled for the client (e.g. `override.fetch.runtimeValidation`).
   *
   * @default false
   */
  includeSchemaInArguments?: boolean;
  /**
   * @deprecated Renamed to `includeSchemaInArguments`, since it also covers
   * valibot and effect schemas. The old name will be removed in a future major
   * release.
   */
  includeZodSchemaInArguments?: boolean;
}

export interface JsDocOptions {
  filter?: (
    schema: Record<string, unknown>,
  ) => { key: string; value: string }[];
}

export interface NormalizedJsDocOptions {
  filter?: (
    schema: Record<string, unknown>,
  ) => { key: string; value: string }[];
}

export interface OverrideOutputContentType {
  include?: string[];
  exclude?: string[];
}

/**
 * Strategy controlling how an existing hono handler file is treated on
 * regeneration.
 *
 * - `smart` (default): non-destructively reconcile orval-owned imports and
 *   `zValidator` arguments and append handlers for new operations, preserving
 *   all user-authored imports, middleware, bodies, and top-level code.
 * - `skip`: leave an existing handler file byte-for-byte unchanged.
 * - `full`: rebuild the preamble and validator chain from the spec, splicing
 *   back only the handler body. Drops custom imports/middleware/helpers.
 */
export type HonoHandlerStrategy = 'smart' | 'skip' | 'full';

export interface NormalizedHonoOptions {
  handlers?: string;
  handlerGenerationStrategy: HonoHandlerStrategy;
  compositeRoute: string;
  validator: boolean | 'hono';
  validatorOutputPath: string;
}

export interface ZodDateTimeOptions {
  offset?: boolean;
  local?: boolean;
  precision?: number;
}

export interface ZodTimeOptions {
  precision?: -1 | 0 | 1 | 2 | 3;
}

/**
 * Target Zod major version for generated output.
 *
 * - `4` — always emit Zod 4-style output (`z.strictObject`, `z.looseObject`,
 *   `z.iso.datetime()`, `.meta()`, …) regardless of the installed `zod` version.
 * - `3` — always emit Zod 3-compatible output (`.strict()`/`.passthrough()`,
 *   `z.string().datetime()`, …) regardless of the installed `zod` version.
 * - `'auto'` — infer the target from the `zod` version resolved in the output
 *   project's `package.json`; when no `zod` package can be detected, fall back
 *   to Zod 4 output.
 */
export type ZodVersionOption = 3 | 4 | 'auto';

export type ZodVariantOption = 'classic' | 'mini';

interface BaseZodOptions<TVersion extends ZodVersionOption = ZodVersionOption> {
  strict?: {
    param?: boolean;
    query?: boolean;
    header?: boolean;
    body?: boolean;
    response?: boolean;
  };
  generate?: {
    param?: boolean;
    query?: boolean;
    header?: boolean;
    body?: boolean;
    response?: boolean;
  };
  coerce?: {
    param?: boolean | ZodCoerceType[];
    query?: boolean | ZodCoerceType[];
    header?: boolean | ZodCoerceType[];
    body?: boolean | ZodCoerceType[];
    response?: boolean | ZodCoerceType[];
  };
  preprocess?: {
    param?: Mutator;
    query?: Mutator;
    header?: Mutator;
    body?: Mutator;
    response?: Mutator;
  };
  /**
   * Mutator referencing a function called once per emitted validator at schema
   * construction time. It receives codegen-time context (operation, location,
   * schema name, field path, validator name) and returns a Zod `params` object
   * (e.g. `{ error: ... }`) that is appended as the trailing argument.
   *
   * The plural name follows Zod's own term for the validator's second argument
   * (`z.string(params)`) and is unrelated to the singular `param` key used by
   * `generate` / `coerce` / `preprocess` above, which refers to the path-parameter
   * location.
   */
  params?: Mutator;
  useBrandedTypes?: boolean;
  /**
   * When true, each generated `export const X = <zod schema>` is followed by
   * `export type X = zod.input<typeof X>;` and
   * `export type XOutput = zod.output<typeof X>;`, including the `Item`
   * schema split out for a bounded/array body or response. Default `false`.
   */
  generateCompanionTypes?: boolean;

  /** Accepts a list of objects specifying OpenAPI property type and format for which
   * to append additional .refine() callbacks. These .refine() callbacks are generated
   * according to validatorsGenerator, which has access to the entire OpenAPI Spec object for the property.
   * validatorsGenerator may return either a single validator or a list, or null if evaluation indicates that
   * no refinements should be added. */
  schemaExtension?: SchemaExtension<TVersion>;
}

interface ZodOptionsBase<
  TVersion extends ZodVersionOption,
> extends BaseZodOptions<TVersion> {
  /**
   * Select the generated Zod API style. `classic` imports from `zod`; `mini`
   * imports from `zod/mini` and emits the functional/check-based Zod Mini API.
   * Zod Mini requires a Zod 4 target.
   */
  variant?: ZodVariantOption;
  /**
   * Pin the Zod output target so generation is deterministic instead of
   * inferred from the installed `zod` version. Defaults to `'auto'`, which
   * infers from the detected package and otherwise falls back to Zod 4 output.
   * See {@link ZodVersionOption}.
   */
  version?: TVersion;
  dateTimeOptions?: ZodDateTimeOptions;
  timeOptions?: ZodTimeOptions;
  generateEachHttpStatus?: boolean;
  /**
   * When true, emits one reusable Zod schema per `#/components/schemas/*` `$ref`
   * (with `namingConvention` applied to the name) and references it everywhere
   * instead of inlining. Default `false`. See `docs/superpowers/specs/2026-05-26-reusable-zod-schemas-design.md`.
   */
  generateReusableSchemas?: boolean;
  /**
   * When true (zod v4 only), attaches registry metadata to generated
   * **component** schemas via `.meta({ id, description?, deprecated? })`: `id` is
   * the schema name, plus `description`/`deprecated` when the OpenAPI schema
   * provides them. On zod v3 (which has no `.meta()`) descriptions still emit
   * via `.describe()`. Default `false`.
   */
  generateMeta?: boolean;
  /**
   * When true, a `oneOf`/`anyOf` that carries an OpenAPI `discriminator` is
   * emitted as `zod.discriminatedUnion(key, [...])` (better per-branch errors)
   * instead of a plain `zod.union([...])`, but only when every branch can be
   * represented as an object — otherwise it safely falls back to a union.
   * Default `false` (opt-in), so existing output is unchanged.
   */
  generateDiscriminatedUnion?: boolean;
  /**
   * When true (Zod 4.2+ only), emits `oneOf` as `zod.xor([...])` instead of
   * `zod.union([...])`, so a value matching more than one branch is rejected.
   * Non-strict object branches strip unknown keys, so a subtype payload also
   * matches its supertype (`oneOf: [Pet, Dog]`) and fails `xor`; enable this
   * only when the `oneOf` branches are disjoint. Kept as `zod.union` on Zod 3,
   * Zod 4.0/4.1, when no `zod` version can be detected, when a branch is
   * coerced, for a `oneOf` with a `discriminator`, and when a branch renders
   * looser than the spec (`{}`,
   * `required`-only branches, or keywords such as `not`/`if` that Orval drops).
   * Default `false` (opt-in), so existing output is unchanged.
   */
  generateXor?: boolean;
  /**
   * What to do when a schema construct is validated more loosely than the
   * spec says. `'warn'` generates it anyway, without a message. `'error'`
   * fails the generation with the schema path. Output-wide. Default `'warn'`.
   */
  unsupported?: UnsupportedSchemaMode;
  /**
   * When true (zod v4 only), emits optional object properties with
   * `.exactOptional()` (classic) / `zod.exactOptional()` (mini) instead of
   * `.optional()`, so consumers with `exactOptionalPropertyTypes` infer
   * `{ x?: T }` rather than `{ x?: T | undefined }`. On zod v3 (which has no
   * `.exactOptional()`) this is a no-op and `.optional()` is emitted. Default
   * `false` (opt-in), so existing output is unchanged.
   */
  exactOptional?: boolean;

  /** Accepts a list of objects specifying OpenAPI property type and format for which
   * to append additional .refine() callbacks. These .refine() callbacks are generated
   * according to validatorsGenerator, which has access to the entire OpenAPI Spec object for the property.
   * validatorsGenerator may return either a single validator or a list. */
  schemaExtension?: SchemaExtension<TVersion>;
}

/**
 * Make version: 3 / 4 a discriminator so schemaExtension options are checked
 * against the selected Zod major. `auto` cannot be resolved at type-check time,
 * so it intentionally accepts either version's options.
 */
export type ZodOptions =
  | (ZodOptionsBase<3> & { version: 3 })
  | (ZodOptionsBase<4> & { version: 4 })
  | (ZodOptionsBase<'auto'> & { version?: 'auto' });

/**
 * Per-operation/tag Zod overrides only include settings that are actually
 * merged into the operation-specific generator path. Output-wide target and
 * schema-layout settings belong on `override.zod`, not `override.operations.*`
 * / `override.tags.*`.
 */
export type OperationZodOptions = BaseZodOptions;

/**
 * Runtime source of truth for the `override.zod` keys that may also be set per
 * operation or tag. `NormalizedOperationZodOptions`, the unsupported-key
 * warning, and the operation/tag normalization in `orval` are all derived from
 * this array; the `satisfies` clause plus the `Exclude` assertion below force
 * it to stay in lockstep with `OperationZodOptions`.
 */
export const operationZodOverrideKeys = [
  'strict',
  'generate',
  'coerce',
  'preprocess',
  'params',
  'useBrandedTypes',
  'generateCompanionTypes',
  'schemaExtension',
] as const satisfies readonly (keyof OperationZodOptions)[];

export type OperationZodOverrideKey = (typeof operationZodOverrideKeys)[number];

// Compile-time exhaustiveness: adding a key to `BaseZodOptions` without adding
// it to `operationZodOverrideKeys` makes this alias non-`never` and the
// `satisfies` below fail.
type MissingOperationZodOverrideKey = Exclude<
  keyof OperationZodOptions,
  OperationZodOverrideKey
>;
true satisfies MissingOperationZodOverrideKey extends never ? true : never;

/**
 * Target Effect major version for generated output.
 *
 * - `4` — always emit Effect 4 Schema output (`S.Union([...])`, `.check(...)`,
 *   `S.optionalKey`, …) regardless of the installed `effect` version.
 * - `3` — always emit Effect 3 Schema output (`S.Union(...)`, `.pipe(...)`,
 *   `S.optionalWith`, …) regardless of the installed `effect` version.
 * - `'auto'` — infer the target from the `effect` version resolved in the
 *   output project's `package.json`; when no `effect` package can be detected,
 *   fall back to Effect 4 output.
 */
export type EffectVersionOption = 3 | 4 | 'auto';

export interface EffectOptions {
  strict?: ZodOptions['strict'];
  generate?: ZodOptions['generate'];
  generateEachHttpStatus?: boolean;
  useBrandedTypes?: boolean;
  /**
   * When true, emits optional Struct properties with
   * `S.optionalWith(schema, { exact: true })` (Effect 3) or
   * `S.optionalKey(schema)` (Effect 4) instead of `S.optional(schema)`, so
   * `exactOptionalPropertyTypes` consumers infer `{ x?: T }`. Default `false`.
   */
  exactOptional?: boolean;
  /**
   * Pin the Effect output target instead of inferring it from the installed
   * `effect` version. Defaults to `'auto'`. See {@link EffectVersionOption}.
   */
  version?: EffectVersionOption;
  /**
   * Emit one constant per component schema an operation reaches instead of
   * inlining every `$ref`. Output-wide. Default `false`.
   */
  generateReusableSchemas?: boolean;
}

/** `override.effect` keys that may also be set per operation or tag. */
export type OperationEffectOptions = Omit<
  EffectOptions,
  'generateReusableSchemas'
>;

/**
 * Type-only checks that the component schemas of a schema library, Zod or
 * Valibot, output what the generated models declare.
 */
export interface ModelTypeChecksOptions {
  /**
   * The directory the models are written to, as `output.schemas` names it in
   * the configuration that generates them. A relative path starts at the
   * workspace of this output, which can differ from the workspace of the
   * configuration that writes the models. An absolute path is used as it is.
   */
  models: string;
}

/**
 * What generation does when a schema construct would be validated more
 * loosely than the spec says: `warn` generates it anyway, `error` fails the
 * generation.
 */
export type UnsupportedSchemaMode = 'warn' | 'error';

export interface ValibotOptions {
  strict?: ZodOptions['strict'];
  generate?: ZodOptions['generate'];
  /**
   * When true, optional object properties use `v.exactOptional(schema)` so
   * `exactOptionalPropertyTypes` consumers infer `{ x?: T }`. Default `false`.
   */
  exactOptional?: boolean;
  /**
   * Emit one constant per `#/components/schemas/*` entry instead of inlining
   * every `$ref`. Output-wide. Default `false`.
   */
  generateReusableSchemas?: boolean;
  /**
   * What to do when a schema construct is validated more loosely than the
   * spec says. `'warn'` generates it anyway and logs the cases Orval already
   * warns about. `'error'` fails the generation with the schema path.
   * Output-wide. Default `'warn'`.
   */
  unsupported?: UnsupportedSchemaMode;
}

/** `override.valibot` keys that may also be set per operation or tag. */
export type OperationValibotOptions = Omit<
  ValibotOptions,
  'generateReusableSchemas' | 'unsupported'
>;

export type ZodCoerceType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'bigint'
  | 'date'
  // Not a real `z.coerce.array()` — opting 'array' into `coerce.<location>`
  // wraps array params in a single→array preprocess so a single repeated-key
  // query value (delivered as a scalar by the server framework) still parses.
  | 'array';

type SchemaExtensionFormat = string;

/** Predicate accepted by a Zod `.refine()` call. */
export type RefinementFunction<TValue = never> = (value: TValue) => boolean;

/** Options accepted by the second argument of Zod 3's `.refine()`. */
export type Zod3RefinementParams = {
  message?: string;
  path?: (string | number)[];
  params?: object;
};

/** Zod 3 also permits producing the options from the validated value. */
export type Zod3RefinementOptions<TValue> =
  | string
  | Zod3RefinementParams
  | ((value: TValue) => Zod3RefinementParams);

/** The custom issue handed to Zod 4's `error` callback. */
export interface Zod4RefinementIssue {
  readonly code: 'custom';
  readonly input: unknown;
  readonly path?: Array<string | number>;
  readonly message?: string;
  readonly params?: Record<string, unknown>;
}

/** Options accepted by Zod 4's `.refine()` / `zod.refine()`. */
export type Zod4RefinementOptions =
  | string
  | {
      error?:
        | string
        | ((
            issue: Zod4RefinementIssue,
          ) => string | { message: string } | undefined | null);
      /** @deprecated Zod 4 prefers `error`. */
      message?: string;
      path?: Array<string | number>;
      abort?: boolean;
      when?: (payload: {
        value: unknown;
        issues: readonly unknown[];
      }) => boolean;
      params?: Record<string, unknown>;
    };

/**
 * Match `.refine()` options to the generated Zod version. When version is
 * `'auto'` (or not supplied), both forms remain available because the installed
 * Zod major is only determined during generation.
 */
export type ZodRefinementOptions<
  TValue = never,
  TVersion extends ZodVersionOption = ZodVersionOption,
> = TVersion extends 3
  ? Zod3RefinementOptions<TValue>
  : TVersion extends 4
    ? Zod4RefinementOptions
    : Zod3RefinementOptions<TValue> | Zod4RefinementOptions;

/**
 * Values captured from a refinement's lexical environment. `$imports` contains
 * static ES import declarations to emit in the generated module, rather than
 * values to serialize into a closure. Import names are checked against free
 * identifiers in the callable and callbacks nested inside `options`.
 */
export type RefinementBindings = Readonly<Record<string, unknown>> & {
  readonly $imports?: readonly string[];
};

/**
 * A refinement plus its optional Zod `.refine()` second argument. Both the
 * validator and any functions nested inside `options` can capture values from
 * `bindings`. If no bindings are needed, null is an acceptable value.
 */
export type BoundRefinement<
  TValue = never,
  TVersion extends ZodVersionOption = ZodVersionOption,
> = {
  callable: RefinementFunction<TValue>;
  options?: ZodRefinementOptions<TValue, TVersion>;
  bindings: RefinementBindings | null;
};

/** An internal evaluator that automatically assigns a type to the BoundRefinement given a known OpenAPI type. */
type SchemaExtensionValue<T extends PrimitiveSchemaType> = T extends 'string'
  ? string
  : T extends 'number' | 'integer'
    ? number
    : T extends 'boolean'
      ? boolean
      : T extends 'array'
        ? unknown[]
        : T extends 'object'
          ? Record<string, unknown>
          : unknown;

/** An individual entry within the schemaExtension parameter list. Can accept manually defined types or automatically infer types */
export type SchemaExtensionEntry<
  T extends PrimitiveSchemaType,
  TValue = SchemaExtensionValue<T>,
  TVersion extends ZodVersionOption = ZodVersionOption,
> = {
  type: T;
  format: SchemaExtensionFormat;
  validatorsGenerator: (
    openapi_object: Exclude<SchemaObject, boolean>,
  ) =>
    | null
    | undefined
    | BoundRefinement<TValue, TVersion>
    | BoundRefinement<TValue, TVersion>[];
};

/**
 * A helper method that defines a SchemaExtensionEntry according to the provided types. Used for cases where the inferred type may not match
 * the type that is actually expected by the time the refinement occurs. As an example, a refinement that accepts a Date due to orval's
 * string-to-date support will need to use this to specify that the type is string, and the expected value is Date.
 * @param entry The callable to specify the type for
 * @returns An explicitly typed callable with the appropriate type and value parameter.
 */
export const defineSchemaExtension = <
  T extends PrimitiveSchemaType,
  TValue = SchemaExtensionValue<T>,
  TVersion extends ZodVersionOption = ZodVersionOption,
>(
  entry: SchemaExtensionEntry<T, TValue, TVersion>,
): SchemaExtensionEntry<T, TValue, TVersion> => entry;

/** Additional validation checks to append to validation chains for properties of type SchemaType
 * (excluding null and unknown types) and any format SchemaExtensionFormat.  */
export type SchemaExtension<
  TVersion extends ZodVersionOption = ZodVersionOption,
> = {
  [T in PrimitiveSchemaType]: SchemaExtensionEntry<T, never, TVersion>;
}[PrimitiveSchemaType][];

/** Known OpenAPI string formats with autocomplete, open to any string */
export type StringFormat = 'date' | 'date-time' | 'time' | (string & {});

export interface FormatTypeImport {
  name: string;
  importPath: string;
  default?: boolean;
}

/** User-facing configuration for a single string-format type override */
export interface FormatTypeConfig {
  /** TypeScript type name (e.g. 'Dayjs', 'Temporal.PlainDate', 'UUID') */
  type: string;
  /** Import for the type if needed */
  import?: FormatTypeImport;
  /** Function expression turning a wire string into `type` (e.g. 'dayjs') */
  decode?: string;
  decodeImport?: FormatTypeImport;
  /** Function expression turning a `type` value into its wire string */
  encode?: string;
  encodeImport?: FormatTypeImport;
  /** Zod schema config */
  zod?: {
    /** Expression appended as .transform() (e.g. 'dayjs') */
    transform?: string;
    /** Import for the transform function */
    transformImport?: FormatTypeImport;
    /** Replace the entire Zod schema chain with a custom codec reference */
    codec?: string;
    /** Import for the codec */
    codecImport?: FormatTypeImport;
  };
  /** Effect schema config */
  effect?: {
    /** Effect schema decoding the wire string into `type` */
    schema: string;
    /** Import for the schema */
    schemaImport?: FormatTypeImport;
  };
  /** Faker mock expression override */
  mock?: string;
  /** Import for the mock expression's runtime dependency */
  mockImport?: FormatTypeImport;
  /** Wire string factory methods pass to `decode` for a value without a default */
  factoryDefault?: string;
}

export type FormatTypeMap = { [K in StringFormat]?: FormatTypeConfig };

export interface NormalizedFormatTypeConfig {
  type: string;
  import?: GeneratorImport;
  decode?: string;
  decodeImport?: GeneratorImport;
  encode?: string;
  encodeImport?: GeneratorImport;
  zod?: {
    transform?: string;
    transformImport?: GeneratorImport;
    codec?: string;
    codecImport?: GeneratorImport;
  };
  effect?: {
    schema: string;
    schemaImport?: GeneratorImport;
  };
  mock?: string;
  mockImport?: GeneratorImport;
  factoryDefault?: string;
}

export type NormalizedFormatTypeMap = {
  [K in StringFormat]?: NormalizedFormatTypeConfig;
};

export interface NormalizedZodOptions {
  variant: ZodVariantOption;
  version: ZodVersionOption;
  strict: {
    param: boolean;
    query: boolean;
    header: boolean;
    body: boolean;
    response: boolean;
  };
  generate: {
    param: boolean;
    query: boolean;
    header: boolean;
    body: boolean;
    response: boolean;
  };
  coerce: {
    param: boolean | ZodCoerceType[];
    query: boolean | ZodCoerceType[];
    header: boolean | ZodCoerceType[];
    body: boolean | ZodCoerceType[];
    response: boolean | ZodCoerceType[];
  };
  preprocess?: {
    param?: NormalizedMutator;
    query?: NormalizedMutator;
    header?: NormalizedMutator;
    body?: NormalizedMutator;
    response?: NormalizedMutator;
  };
  schemaExtension?: SchemaExtension;
  params?: NormalizedMutator;
  generateEachHttpStatus: boolean;
  useBrandedTypes: boolean;
  generateReusableSchemas: boolean;
  generateMeta: boolean;
  generateDiscriminatedUnion: boolean;
  generateXor: boolean;
  unsupported: UnsupportedSchemaMode;
  exactOptional: boolean;
  generateCompanionTypes: boolean;
  dateTimeOptions: ZodDateTimeOptions;
  timeOptions: ZodTimeOptions;
}

export type NormalizedOperationZodOptions = Pick<
  NormalizedZodOptions,
  OperationZodOverrideKey
>;

export interface NormalizedModelTypeChecksOptions {
  /** The absolute path of the directory the models are written to. */
  models: string;
}

export interface NormalizedValibotOptions {
  strict: NormalizedZodOptions['strict'];
  generate: NormalizedZodOptions['generate'];
  exactOptional: boolean;
  generateReusableSchemas: boolean;
  unsupported: UnsupportedSchemaMode;
}

export interface NormalizedEffectOptions {
  strict: NormalizedZodOptions['strict'];
  generate: NormalizedZodOptions['generate'];
  generateEachHttpStatus: boolean;
  useBrandedTypes: boolean;
  exactOptional: boolean;
  version: EffectVersionOption;
  generateReusableSchemas: boolean;
}

/**
 * A single parameter value for `mutationInvalidates` params.
 *
 * - `string` – treated as a variable reference, e.g. `"petId"` → `variables.petId`
 * - `{ literal: string }` – emitted as a string literal, e.g. `{ literal: "@me" }` → `"@me"`
 */
export type InvalidateTargetParam = string | { literal: string };

export type InvalidateTarget =
  | string
  | {
      query: string;
      params?: InvalidateTargetParam[] | Record<string, InvalidateTargetParam>;
      invalidateMode?: 'invalidate' | 'reset';
      file?: string;
    };

export interface MutationInvalidatesRule {
  onMutations: string[];
  invalidates: InvalidateTarget[];
}

export type MutationInvalidatesConfig = MutationInvalidatesRule[];

export interface MutationInvalidatesOperation {
  /** The document's `operationId`, or the one orval derives when it has none. */
  operationId: string;
  /** The name rules use in `onMutations` and `invalidates`. */
  operationName: string;
  verb: Verbs;
  /** The path as written in the document, e.g. `/pets/{petId}`. */
  path: string;
  /** The names a target's `params` refer to. */
  pathParams: string[];
  tags: string[];
}

export interface MutationInvalidatesQuery extends MutationInvalidatesOperation {
  /** Target names of the generated query keys, e.g. `listPets`, `listPetsInfinite`. */
  queryKeys: string[];
}

export interface MutationInvalidatesContext {
  mutations: MutationInvalidatesOperation[];
  queries: MutationInvalidatesQuery[];
}

export type MutationInvalidatesFn = (
  context: MutationInvalidatesContext,
) => MutationInvalidatesConfig;

export type MutationInvalidatesOption =
  | MutationInvalidatesConfig
  | MutationInvalidatesFn;

export interface HonoOptions {
  handlers?: string;
  handlerGenerationStrategy?: HonoHandlerStrategy;
  compositeRoute?: string;
  validator?: boolean | 'hono';
  validatorOutputPath?: string;
}

/** `override.hono` keys that may also be set per operation or tag. */
export type OperationHonoOptions = Pick<
  HonoOptions,
  'handlerGenerationStrategy'
>;

export interface McpServerOptions {
  path: string;
  name?: string;
  default?: boolean;
}

export interface NormalizedMcpServerOptions {
  path: string;
  name?: string;
  default: boolean;
}

export interface McpHandlerOptions {
  path: string;
  name?: string;
  default?: boolean;
}

export interface NormalizedMcpHandlerOptions {
  path: string;
  name?: string;
  default: boolean;
}

export interface McpOptions {
  /**
   * Custom server function that `server.ts` calls instead of `serveStdio`.
   * Cannot be combined with `generateServer: false`.
   */
  server?: McpServerOptions;
  /**
   * Whether to generate `server.ts`, the file that starts the server. Set it
   * to `false` to start the server from your own file, with the
   * `createMcpServer` that `mcp-server.ts` exports. Default `true`.
   */
  generateServer?: boolean;
  handler?: McpHandlerOptions;
  /**
   * Cache hints the generated server attaches to list and read results on
   * MCP 2026-07-28 connections. Passed to `McpServer` as is; omitted by
   * default so the SDK's own default (`ttlMs: 0`, `private`) applies.
   *
   * The generated tool list is fixed at build time, so `tools/list` is a
   * typical candidate for `cacheScope: 'public'` with a TTL of a few minutes
   * to an hour. The server never sends `listChanged`, so a redeploy with new
   * tools becomes visible only once the TTL expires.
   */
  cacheHints?: McpSdkServerOptions['cacheHints'];
  /**
   * Serves a folder of Agent Skills through the MCP Skills extension
   * (SEP-2640). Requires `@modelcontextprotocol/server` 2.6.0 or later.
   */
  skills?: McpSkillsOptions;
}

export interface McpSkillsOptions {
  /** Folder of skill folders, each holding a `SKILL.md`. */
  path: string;
  /** Organisational prefix: `'acme'` serves `skill://acme/<skill>/…`. */
  prefix?: string;
  /** `ttlMs` / `cacheScope` for skills/list, skills/get and skill files (2026-07-28). */
  cacheHint?: McpSdkCacheHint;
}

export interface NormalizedMcpSkillsOptions {
  path: string;
  prefix?: string;
  cacheHint?: McpSdkCacheHint;
}

export interface NormalizedMcpOptions {
  server?: NormalizedMcpServerOptions;
  generateServer: boolean;
  /**
   * Set by the content mapper, not by the user: everything goes into the target
   * instead of files that import each other. The caller adds the definition of
   * the server, from `generateMcpServerDefinition`.
   */
  singleModule?: boolean;
  handler?: NormalizedMcpHandlerOptions;
  cacheHints?: McpSdkServerOptions['cacheHints'];
  skills?: NormalizedMcpSkillsOptions;
}

/**
 * Strategy controlling how a Zod-backed client reacts to a response that fails
 * runtime validation.
 *
 * - `throw`: call `Schema.parse(data)` and let it throw (identical to the legacy
 *   boolean `true` behaviour).
 * - `both`: `safeParse` the payload, `console.error` the raw error for
 *   production visibility, then re-throw so the failure still surfaces through
 *   the client's native error channel. The error is a `ZodError`, or a
 *   `StandardSchemaError` carrying `issues` when `standardSchema` is on.
 */
export type RuntimeValidationStrategy = 'throw' | 'both';

/**
 * Per-client runtime-validation configuration surface.
 *
 * `true` is the canonical form of `{ strategy: 'throw' }`; `false`/omitted
 * disables validation. Both remain backward compatible with the original
 * boolean toggle.
 */
export type RuntimeValidation =
  | boolean
  | {
      /** @default 'throw' */
      strategy?: RuntimeValidationStrategy;
      /**
       * Validate through the Standard Schema interface instead of Zod's
       * `parse`/`safeParse`. Failures throw a `StandardSchemaError` with `issues`.
       */
      standardSchema?: boolean;
      /**
       * Also validate error (non-2xx) bodies against the schema declared for
       * their status code. A status without a schema is returned as parsed.
       */
      errorResponses?: boolean;
      /**
       * Also validate each event of a `text/event-stream` response and each line
       * of an ndjson one before it is yielded. An invalid one ends the stream.
       */
      streamEvents?: boolean;
    };

/**
 * Canonical, normalized runtime-validation configuration consumed by the client
 * generators.
 */
export interface NormalizedRuntimeValidation {
  enabled: boolean;
  strategy: RuntimeValidationStrategy;
  /** Set only when configured, so default normalized values are unchanged. */
  standardSchema?: boolean;
  /** Set only when configured, so default normalized values are unchanged. */
  errorResponses?: boolean;
  /** Set only when configured, so default normalized values are unchanged. */
  streamEvents?: boolean;
}

/**
 * Angular's `runtimeValidation` surface. On top of the shared forms, the object
 * form can opt JSON request bodies into parsing before they are sent. The
 * object form enables response validation too, with `strategy` defaulting to
 * `throw`.
 */
export type AngularRuntimeValidation =
  | boolean
  | {
      strategy?: RuntimeValidationStrategy;
      /**
       * Parse JSON request bodies with the generated Zod schema before the
       * request is sent. `strategy` applies to request bodies as well.
       *
       * @default false
       */
      requestBodies?: boolean;
      /**
       * Validate through the Standard Schema interface (`schema['~standard']`)
       * instead of Zod's `parse`/`safeParse`.
       */
      standardSchema?: boolean;
    };

export interface NormalizedAngularRuntimeValidation extends NormalizedRuntimeValidation {
  /** Omitted is the same as `false`. */
  requestBodies?: boolean;
}

export type InfiniteQueryParamLocation = 'query' | 'body';

export interface StreamedQueryOptions {
  /**
   * What a refetch does with the entries already received. Left to TanStack
   * Query's own default, `'reset'`, when unset.
   *
   * - `'reset'`: clear them and go back to `pending`, or to `initialData` when
   *   set (depends on the TanStack Query version)
   * - `'append'`: keep them and add the new ones
   * - `'replace'`: keep them until the new stream ends, then swap
   *
   * `'append'` and `'replace'` keep entries fetched with earlier credentials.
   * The generated query key has no request headers, so use a separate key or
   * `QueryClient` per user or tenant.
   */
  refetchMode?: 'append' | 'reset' | 'replace';
}

export interface QueryDocsOptions {
  /**
   * Add an `@route METHOD /path` line to the JSDoc of generated hooks.
   *
   * @default false
   */
  route?: boolean;
}

/**
 * Classifies an operation as a Query (`true`) or a Mutation (`false`),
 * overriding the default HTTP-verb rule. Explicit `useQuery` / `useMutation`
 * still take precedence.
 */
export type QueryHookPredicate = (
  operation: OpenApiOperationObject,
  verb: Verbs,
) => boolean;

export interface NormalizedQueryOptions {
  /**
   * Classify operations as Queries or Mutations, overriding the default
   * `GET` → Query rule. Useful for read-only `POST` search endpoints.
   */
  isQuery?: QueryHookPredicate;
  useQuery?: boolean;
  useSuspenseQuery?: boolean;
  useMutation?: boolean;
  useInfinite?: boolean;
  useSuspenseInfiniteQuery?: boolean;
  useInfiniteQueryParam?: string | string[];
  /**
   * Where the `useInfiniteQueryParam` page param lives. `'query'` pages
   * through a URL query parameter; `'body'` pages through a property of the
   * JSON request body, for `POST` endpoints that paginate with a filter body.
   *
   * @default 'query'
   */
  useInfiniteQueryParamLocation?: InfiniteQueryParamLocation;
  usePrefetch?: boolean;
  useInvalidate?: boolean;
  useSetQueryData?: boolean;
  useGetQueryData?: boolean;
  /**
   * Hold a query whose params are not resolved yet with `skipToken` instead of
   * the generated `enabled` guard, so a caller's own `enabled` cannot replace
   * the check and `refetch()` cannot bypass it. TanStack Query v5 only.
   */
  useSkipToken?: boolean;
  /**
   * Extra JSDoc emitted on generated query and mutation hooks.
   */
  docs?: QueryDocsOptions;
  /**
   * Options for the queries of NDJSON and SSE operations.
   */
  streamedQuery?: StreamedQueryOptions;

  options?: Record<string, unknown>;
  queryKey?: NormalizedMutator;
  queryOptions?: NormalizedMutator;
  mutationOptions?: NormalizedMutator;
  shouldExportMutatorHooks?: boolean;
  shouldExportHttpClient?: boolean;
  shouldExportKeys?: boolean;
  shouldFilterQueryKey?: boolean;
  queryKeyFilter?: string;
  shouldSplitQueryKey?: boolean;
  /**
   * Take the request body as `data` in the mutation variables, instead of
   * naming it after its type. `pinia-colada` only: the TanStack Query clients
   * always do.
   *
   * @default false
   */
  mutationBodyAsData?: boolean;
  useOperationIdAsQueryKey?: boolean;
  queryKeyHeaders?: string[];
  signal?: boolean;
  version?: 3 | 4 | 5;
  mutationInvalidates?: MutationInvalidatesOption;
  runtimeValidation?: NormalizedRuntimeValidation;
}

export interface QueryOptions {
  useQuery?: boolean;
  useSuspenseQuery?: boolean;
  useMutation?: boolean;
  useInfinite?: boolean;
  useSuspenseInfiniteQuery?: boolean;
  useInfiniteQueryParam?: string | string[];
  /**
   * Where the `useInfiniteQueryParam` page param lives. `'query'` pages
   * through a URL query parameter; `'body'` pages through a property of the
   * JSON request body, for `POST` endpoints that paginate with a filter body.
   *
   * @default 'query'
   */
  useInfiniteQueryParamLocation?: InfiniteQueryParamLocation;
  usePrefetch?: boolean;
  useInvalidate?: boolean;
  useSetQueryData?: boolean;
  useGetQueryData?: boolean;
  /**
   * Hold a query whose params are not resolved yet with `skipToken` instead of
   * the generated `enabled` guard, so a caller's own `enabled` cannot replace
   * the check and `refetch()` cannot bypass it. TanStack Query v5 only.
   */
  useSkipToken?: boolean;
  /**
   * Extra JSDoc emitted on generated query and mutation hooks.
   */
  docs?: QueryDocsOptions;
  /**
   * Options for the queries of NDJSON and SSE operations.
   */
  streamedQuery?: StreamedQueryOptions;
  /**
   * Classify operations as Queries or Mutations, overriding the default
   * `GET` → Query rule. Useful for read-only `POST` search endpoints.
   */
  isQuery?: QueryHookPredicate;

  options?: Record<string, unknown>;
  queryKey?: Mutator;
  queryOptions?: Mutator;
  mutationOptions?: Mutator;
  shouldExportMutatorHooks?: boolean;
  shouldExportHttpClient?: boolean;
  shouldExportKeys?: boolean;
  /**
   * @deprecated Renamed to `shouldExportKeys`, since it now also exports mutation keys
   */
  shouldExportQueryKey?: boolean;
  shouldFilterQueryKey?: boolean;
  queryKeyFilter?: string;
  shouldSplitQueryKey?: boolean;
  /**
   * Take the request body as `data` in the mutation variables, instead of
   * naming it after its type. `pinia-colada` only: the TanStack Query clients
   * always do.
   *
   * @default false
   */
  mutationBodyAsData?: boolean;
  useOperationIdAsQueryKey?: boolean;
  /** Header parameters to include in the generated query keys, matched case-insensitively. Requires `output.headers`. */
  queryKeyHeaders?: string[];
  signal?: boolean;
  version?: 3 | 4 | 5;
  mutationInvalidates?: MutationInvalidatesOption;
  runtimeValidation?: RuntimeValidation;
}

export interface AngularOptions {
  provideIn?: 'root' | 'any' | boolean;
  /**
   * Preferred name for configuring how retrieval-style operations are emitted.
   *
   * - `httpClient`: keep retrievals as service methods
   * - `httpResource`: emit retrievals as Angular `httpResource` helpers
   * - `both`: emit retrieval helpers and keep service methods where needed
   *
   * Mutation-style operations still use generated `HttpClient` service methods
   * by default unless a per-operation override forces a different behavior.
   */
  retrievalClient?: 'httpClient' | 'httpResource' | 'both';
  /**
   * Backward-compatible alias for `retrievalClient`.
   *
   * Kept for compatibility with existing configs.
   */
  client?: 'httpClient' | 'httpResource' | 'both';
  runtimeValidation?: AngularRuntimeValidation;
  httpResource?: AngularHttpResourceOptions;
  /**
   * Opt-in: compose the runtime base URL for this output via Angular DI
   * (an `InjectionToken`) instead of baking a static prefix into every
   * route at generation time. Angular-client only; mutually exclusive with
   * the top-level `output.baseUrl`.
   */
  baseUrl?: AngularBaseUrlOptions;
  /**
   * Controls how object-typed query parameters are serialized when no
   * `paramsSerializer` is configured.
   *
   * - `spec` (default): honor the OpenAPI parameter's `style`/`explode` —
   *   `form` + `explode: true` (the OpenAPI default) spreads the object's
   *   properties as top-level query params, `form` + `explode: false` joins
   *   them into a single comma-separated value, and `deepObject` emits
   *   bracketed `name[prop]` keys.
   * - `legacy`: restore the pre-#3705 behavior of silently dropping
   *   object-typed query params from the generated request.
   *
   * Has no effect when a `paramsSerializer` or `paramsFilter` is configured
   * for the operation — those remain in full control of the raw value. See
   * issue #3705.
   */
  queryObjectSerialization?: 'spec' | 'legacy';
  /**
   * Emit the `observe: 'body' | 'events' | 'response'` overloads on generated
   * `HttpClient` service methods.
   *
   * Set to `false` to emit only the `observe: 'body'` signature
   * (`Observable<TData>`), which keeps generated services easy to mock with
   * tools such as Vitest, Jasmine, Spectator or ng-mocks. See issue #4289.
   *
   * @default true
   */
  observeOverloads?: boolean;
  /** Controls HttpClient observe methods. When set, takes precedence over observeOverloads. */
  observeMode?: 'overloads' | 'separate' | 'body';
}

export interface NormalizedAngularOptions {
  provideIn: 'root' | 'any' | boolean;
  /**
   * Always set at the output level. A tag or operation override that sets
   * `httpResource.mutator` can omit it, which keeps the default for the HTTP
   * method.
   */
  client?: 'httpClient' | 'httpResource' | 'both';
  runtimeValidation: NormalizedAngularRuntimeValidation;
  httpResource?: NormalizedAngularHttpResourceOptions;
  baseUrl?: AngularBaseUrlOptions;
  queryObjectSerialization: 'spec' | 'legacy';
  /**
   * Always set at the output level; omitted on tag/operation overrides that
   * don't specify it so the output-level value is preserved when merged.
   */
  observeOverloads?: boolean;
  observeMode?: AngularOptions['observeMode'];
}

export interface AngularHttpResourceOptions {
  /**
   * Value to expose while the resource is idle/loading.
   *
   * Serialized as a literal into generated code.
   */
  defaultValue?: unknown;
  /**
   * Debug name shown in Angular DevTools. Requires Angular 21.1 or later.
   *
   * @default the operation name
   */
  debugName?: string;
  /**
   * Raw code expression for HttpResourceOptions.injector.
   * Example: `inject(Injector)`.
   */
  injector?: string;
  /**
   * Raw code expression for HttpResourceOptions.equal.
   * Example: `(a, b) => a.id === b.id`.
   */
  equal?: string;
  /**
   * Changes the request of the generated `httpResource` functions. Takes the
   * request as its only argument. Replaces `override.mutator` for these
   * functions, while `HttpClient` service methods keep `override.mutator`.
   */
  mutator?: Mutator;
}

export interface NormalizedAngularHttpResourceOptions extends Omit<
  AngularHttpResourceOptions,
  'mutator'
> {
  mutator?: NormalizedMutator;
}

export interface SwrOptions {
  useInfinite?: boolean;
  useSWRMutationForGet?: boolean;
  useSuspense?: boolean;
  generateErrorTypes?: boolean;
  swrOptions?: unknown;
  swrMutationOptions?: unknown;
  swrInfiniteOptions?: unknown;
}

export interface NormalizedAxiosOptions {
  includeHttpResponseReturnType: boolean;
}

export interface AxiosOptions {
  /**
   * Include the HTTP status in the return type so it discriminates the
   * response data type.
   *
   * @default false
   */
  includeHttpResponseReturnType?: boolean;
}

export interface NormalizedFetchOptions {
  asyncInferredMutator?: boolean;
  includeHttpResponseReturnType: boolean;
  forceSuccessResponse: boolean;
  includeHttpErrorResponse?: boolean;
  includeSecurity?: boolean;
  serializeResponseHeaders: boolean;
  jsonReviver?: Mutator;
  runtimeValidation: NormalizedRuntimeValidation;
  /** Set only when configured, so default normalized values are unchanged. */
  sseEvent?: FetchSseEvent;
  useSingleArgument?: boolean;
  returnErrors?: boolean;
  useRuntimeFetcher: boolean;
  httpClientInjection?: 'factory';
  /**
   * Serialization format for array query parameters that do not have an explicit
   * `explode` setting in the OpenAPI spec.
   *
   * - `repeat` — repeat the key for each value: `foo=1&foo=2`
   * - `brackets` — append `[]` to the key: `foo[]=1&foo[]=2`
   * - `comma` — join values with a comma: `foo=1,2`
   */
  arrayFormat?: 'repeat' | 'brackets' | 'comma';
  runtimeImplementationStyle: FetchRuntimeImplementationStyle;
  runtimeOutputPath: string;
  clientConfigOutputPath: string;
}

export type FetchRuntimeImplementationStyle = 'inline' | 'shared';

export type FetchSseEvent = 'data' | 'full';

export interface FetchOptions {
  /** Make inferred Promise-returning mutator operations async. @default false */
  asyncInferredMutator?: boolean;
  includeHttpResponseReturnType?: boolean;
  forceSuccessResponse?: boolean;
  /**
   * Pass full error response types to a custom mutator's ErrorType and declared
   * error statuses/media types in its third argument. Requires response envelopes,
   * forceSuccessResponse, and a non-hook mutator accepting three arguments.
   * Only explicit error status codes are supported after content-type filtering.
   *
   * @default false
   */
  includeHttpErrorResponse?: boolean;
  /**
   * Pass each operation's effective OpenAPI security requirements (its own
   * `security`, else the document's) to a custom mutator's third argument, so
   * one mutator can pick the credentials per operation. Requires a non-hook
   * mutator accepting three arguments.
   *
   * @default false
   */
  includeSecurity?: boolean;
  /**
   * Return response `headers` as a plain `Record<string, string>` instead of a
   * `Headers` instance, so the response stays serializable. Keys are lowercased
   * and `set-cookie` is omitted. With a `mutator` this only changes the declared
   * type — the mutator must return headers in that shape itself.
   *
   * @default false
   */
  serializeResponseHeaders?: boolean;
  jsonReviver?: Mutator;
  runtimeValidation?: RuntimeValidation;
  /**
   * What a `text/event-stream` response yields for each event: its decoded
   * `data`, or with `'full'` an `{ event, data, id }` object.
   *
   * @default 'data'
   */
  sseEvent?: FetchSseEvent;
  /**
   * Request functions take the path parameters, `data`, `params` and `headers`
   * as one object before `options`: `updatePet({ petId, data }, options)`.
   * Applies to `client: 'fetch'` and to custom clients built on it.
   *
   * @default false
   */
  useSingleArgument?: boolean;
  /**
   * Request functions return `{ data, error }` instead of the response, and
   * throw only when called with `throwOnError: true`. Requires
   * `runtimeImplementationStyle: 'shared'`, and applies to `client: 'fetch'` and
   * to custom clients built on it. Streams and calls with a mutator don't change.
   *
   * @default false
   */
  returnErrors?: boolean;
  useRuntimeFetcher?: boolean;
  /**
   * When `'factory'`, wraps all generated functions inside a factory closure
   * that accepts a `fetch` implementation once, instead of passing it per-call.
   * Applies to `client: 'fetch'` only, and is read from `output.override.fetch`.
   *
   * @default undefined (top-level functions, fetchFn passed per-call)
   */
  httpClientInjection?: 'factory';
  /**
   * Serialization format for array query parameters that do not have an explicit
   * `explode` setting in the OpenAPI spec.
   *
   * - `repeat` — repeat the key for each value: `foo=1&foo=2`
   * - `brackets` — append `[]` to the key: `foo[]=1&foo[]=2`
   * - `comma` — join values with a comma: `foo=1,2`
   */
  arrayFormat?: 'repeat' | 'brackets' | 'comma';
  /**
   * `'shared'` generates the execution logic once into a shared runtime and
   * turns every operation into a thin wrapper. Read from `output.override.fetch` only.
   *
   * @default 'inline'
   */
  runtimeImplementationStyle?: FetchRuntimeImplementationStyle;
  /** @default `runtime.ts` next to the target */
  runtimeOutputPath?: string;
  /** Emitted only with a global `mutator`. @default `client-config.ts` next to the target */
  clientConfigOutputPath?: string;
}

export type InputTransformerFn = (
  spec: OpenApiDocument,
) => OpenApiDocument | Promise<OpenApiDocument>;

type InputTransformer = string | InputTransformerFn;

export interface OverrideInput {
  transformer?: InputTransformer;
}

export interface OperationOptions {
  transformer?: OutputTransformer;
  mutator?: Mutator;
  mock?: {
    data?: MockData;
    properties?: MockProperties;
  };
  contentType?: OverrideOutputContentType;
  splitByContentType?: boolean;
  query?: QueryOptions;
  angular?: AngularOptions;
  swr?: SwrOptions;
  zod?: OperationZodOptions;
  effect?: OperationEffectOptions;
  valibot?: OperationValibotOptions;
  hono?: OperationHonoOptions;
  operationName?: (
    operation: OpenApiOperationObject,
    route: string,
    verb: Verbs,
  ) => string | [string, string];
  axios?: AxiosOptions;
  fetch?: FetchOptions;
  formData?: boolean | Mutator | FormDataType<Mutator>;
  formUrlEncoded?: boolean | Mutator;
  paramsSerializer?: Mutator;
  paramsFilter?: Mutator;
  requestOptions?: object | boolean;
  /** Request options callers cannot override; see the `requestOptions` docs. */
  lockedRequestOptions?: Record<string, unknown>;
}

export type Hook = 'afterAllFilesWrite';

export type HookFunction<TArgs extends unknown[] = unknown[]> = (
  ...args: TArgs
) => void | Promise<void>;

export interface HookOption {
  command: string | HookFunction;
  injectGeneratedDirsAndFiles?: boolean;
}

export type HookCommand =
  | string
  | HookFunction
  | HookOption
  | (string | HookFunction | HookOption)[];

export type NormalizedHookCommand = HookCommand[];

export type HooksOptions<T = HookCommand | NormalizedHookCommand> = Partial<
  Record<Hook, T>
>;

export type NormalizedHookOptions = HooksOptions<NormalizedHookCommand>;

/**
 * Operation methods orval generates clients for: every one in
 * {@link OPERATION_METHODS} but `trace`, which browsers' `fetch` refuses.
 */
export type Verbs = Exclude<(typeof OPERATION_METHODS)[number], 'trace'>;

export const Verbs = {
  GET: 'get' as Verbs,
  PUT: 'put' as Verbs,
  POST: 'post' as Verbs,
  DELETE: 'delete' as Verbs,
  OPTIONS: 'options' as Verbs,
  HEAD: 'head' as Verbs,
  PATCH: 'patch' as Verbs,
  QUERY: 'query' as Verbs,
};

/**
 * Canonical tag name used for the generated bucket that collects untagged operations.
 */
export const DefaultTag = 'default' as const;

export interface ImportOpenApi {
  spec: OpenApiDocument;
  input: NormalizedInputOptions;
  output: NormalizedOutputOptions;
  target: string;
  workspace: string;
  projectName?: string;
}

/** How the client sends a component, see `ContextSpec.jsonInput`. */
export type JsonInputContext = Pick<
  ContextSpec,
  'jsonInput' | 'explodedRefs' | 'formEncoding'
>;

/**
 * The form of a schema that `@orval/zod` renders for an `allOf` that decodes a
 * value, see `ContextSpec.jsonInput`:
 *
 * - `wire` checks the value and decodes nothing.
 * - `open` decodes, and with the `strict` option drops the undeclared keys of
 *   an object, as another part can declare them.
 * - `openWire` is the `wire` form of `open`.
 * - `part` decodes, and records the base64 of each `Blob`, as `open` does.
 */
export type DecodeStep = 'wire' | 'open' | 'openWire' | 'part';

/** A reference to a component that is part of a cycle. */
export interface CircularRefTarget {
  readonly ref: string;
  readonly siblings: Readonly<Record<string, unknown>>;
  readonly hasSiblings: boolean;
  readonly key: string;
  /** Set when the target is the value of a property, not the component. */
  readonly property?: {
    /** Left out for the additional properties. */
    readonly name?: string;
    readonly schema: OpenApiNonBooleanSchemaObject;
  };
}

export interface ContextSpec {
  /**
   * Types optional properties as `T | undefined`, as Zod infers them. It only
   * matters to consumers with `exactOptionalPropertyTypes`.
   */
  optionalAcceptsUndefined?: boolean;
  /** Position of an inline native enum in its source component, shared with its request variants. */
  requestEnums?: {
    declarations: Map<string, { name: string; members: string }>;
    path: readonly (string | number)[];
    projected: boolean;
  };
  projectName?: string;
  target: string;
  workspace: string;
  spec: OpenApiDocument;
  parents?: string[];
  output: NormalizedOutputOptions;
  /**
   * Per-schema dynamic scope mapping `$dynamicAnchor` names to concrete schema
   * entries or generic parameter placeholders. Populated by `buildDynamicScope`.
   */
  dynamicScope?: Partial<Record<string, DynamicScopeEntry>>;
  /**
   * Lazily-built index of every `$dynamicAnchor` declared in
   * `components.schemas`, used by the `resolveDynamicRef` fallback when an
   * anchor is absent from {@link dynamicScope}. Memoized on first miss so the
   * O(numSchemas) scan runs once per spec instead of once per `$dynamicRef`.
   * Populated by `getDynamicAnchorIndex` in `resolvers/ref.ts`.
   */
  dynamicAnchorIndex?: Map<string, DynamicAnchorIndexEntry>;
  /**
   * Tracks array-item mock factory names already emitted per output file scope.
   * Populated by `@orval/mock` when `arrayItems: true` so shared `$ref` item
   * factories are not re-declared within the same file (single/split) or tag
   * bucket (tags/tags-split). Scope keys include the active mock generator
   * type so separate `.msw.ts` / `.faker.ts` files each get their own copy.
   */
  arrayItemMockFactories?: Map<string, Set<string>>;
  /**
   * Set by `@orval/zod` when it generates each component that is part of a
   * cycle as a schema of its own, instead of as an unknown value.
   */
  circularRefs?: {
    /** The schemas belong to a request body, without readOnly properties. */
    isBody?: boolean;
    /** The schemas belong to a response, without writeOnly properties. */
    isResponse?: boolean;
    /** The members of a composition around the current schema are inlined. */
    isInlined?: boolean;
    /**
     * Renders a reference to a component, together with the keywords next to
     * the ref and the keys that an `allOf` around it requires.
     */
    render?: (
      target: CircularRefTarget,
      required: readonly string[],
      input?: JsonInputContext,
      step?: DecodeStep,
    ) => string;
    /**
     * The component in the input of an MCP tool, see `jsonInput`. Undefined for
     * a step that decodes nothing.
     */
    getDefinition?: (
      target: CircularRefTarget,
      input?: JsonInputContext,
      step?: DecodeStep,
    ) => { functions: [string, unknown][]; consts: string[] } | undefined;
  };
  /**
   * Set by `@orval/zod` for the input of an MCP tool, which is always JSON: the
   * schemas decode a `Date` or `Blob` from a string. The value says how the
   * client sends the current schema: as JSON, as a multipart form or as one of
   * its parts. Only a part can be a `Blob`.
   *
   * Zod throws when one part of an `allOf` decodes a value and another passes
   * the string on. So the parts become one object, if that object does the same.
   * Otherwise the intersection first checks the value as it is on the wire. Then
   * each part parses that value, and a generated helper merges the results.
   */
  jsonInput?: 'json' | 'form' | 'part';
  /**
   * The components around the current schema that the client splits into parts,
   * with `formData.arrayHandling: 'explode'`. See `jsonInput`.
   */
  explodedRefs?: readonly string[];
  /** The `encoding` of a multipart form, by property. See `jsonInput`. */
  formEncoding?: Readonly<Record<string, { contentType?: string }>>;
  /**
   * Set by `@orval/mock` while generating per-operation mock output so
   * file-scoped helpers (e.g. array-item factory dedup) can distinguish
   * separate mock generator files.
   */
  activeMockOutputType?: OutputMockType;
  /**
   * Names of all schemas and operations in the current output, used to pick a
   * collision-free value alias for a schema named `Error` during runtime
   * validation.
   */
  reservedSchemaNames?: ReadonlySet<string>;
}

/**
 * Maps a `$dynamicAnchor` name to its resolution target.
 *
 * Concrete entry (bound via `$ref`):
 *   - `name` — the generated TypeScript type name (e.g. `User`)
 *   - `schemaName` — the original key in `components.schemas` (e.g. `User`)
 *
 * Parameter entry (unbound `$defs` placeholder):
 *   - `isParameter` — `true`, signals this is a generic type parameter
 *   - `name` — the `$dynamicAnchor` name used as the type parameter (e.g. `itemType`)
 *   - `schemaName` — same as `name` for parameters
 *
 * Inline entry (anonymous subschema overriding an anchor without a `$ref`):
 *   - `inlineSchema` — the concrete schema object to resolve `$dynamicRef` against.
 *     Takes precedence over the component lookup in `resolveDynamicRef`, so an
 *     inline `$dynamicAnchor` (e.g. inside `allOf` / `items`) correctly shadows
 *     the outer/global anchor. `schemaName` is the anchor name itself.
 */
export interface DynamicScopeEntry {
  name: string;
  schemaName: string;
  isParameter?: boolean;
  inlineSchema?: OpenApiSchemaObject;
}

/**
 * Compact per-anchor result of the single `$dynamicAnchor` index scan.
 *
 * Reproduces the precedence in `resolveDynamicRef`'s fallback without storing
 * full match arrays:
 *   - {@link exactName} — a schema whose key equals the anchor name. Always
 *     wins when present (matches `matches.find(m => m === anchorName)`).
 *   - {@link firstName} / {@link count} — non-exact matches. Only the first is
 *     kept; `count` is capped at 2 because the resolution only distinguishes
 *     "exactly one" from "ambiguous". Recording stops once `count >= 2`, which
 *     is the safe form of "bail early when ambiguous" — a literal early-return
 *     at `count === 2` would regress the exact-name rule when the exact schema
 *     appears later in iteration order.
 */
export interface DynamicAnchorIndexEntry {
  exactName?: string;
  firstName?: string;
  count: number;
}

export const LOG_LEVELS = [
  'error',
  'warn',
  'info',
  'verbose',
  'debug',
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface GlobalOptions {
  watch?: boolean | string | string[];
  logLevel?: LogLevel;
  clean?: boolean | string[];
  formatter?: SupportedFormatter;
  mock?: OutputMocksOption;
  client?: OutputClient;
  httpClient?: OutputHttpClient;
  mode?: OutputMode;
  tsconfig?: string | Tsconfig;
  packageJson?: string;
  input?: string | string[];
  output?: string;
  failOnWarnings?: boolean;
  throwOnError?: boolean;
  outdated?: boolean;
}

export interface Tsconfig {
  baseUrl?: string;
  compilerOptions?: {
    esModuleInterop?: boolean;
    allowSyntheticDefaultImports?: boolean;
    exactOptionalPropertyTypes?: boolean;
    paths?: Record<string, string[]>;
    target?: TsConfigTarget;
    module?: TsConfigModule;
    moduleResolution?: TsConfigModuleResolution;
    allowImportingTsExtensions?: boolean;
  };
  /** TypeScript 7.1 content mappers. */
  contentMappers?: TsconfigContentMapper[];
}

export interface TsconfigContentMapper {
  package?: string;
  extensions?: string[];
}

export type TsConfigTarget =
  | 'es3'
  | 'es5'
  | 'es6'
  | 'es2015'
  | 'es2016'
  | 'es2017'
  | 'es2018'
  | 'es2019'
  | 'es2020'
  | 'es2021'
  | 'es2022'
  | 'es2023'
  | 'es2024'
  | 'es2025'
  | 'esnext'; // https://www.typescriptlang.org/tsconfig#target

/** Accepts both the canonical casing and the all-lowercase variant of a string literal. */
type CaseInsensitive<T extends string> = T | Lowercase<T>;

/**
 * Valid values for the TypeScript `compilerOptions.module` setting.
 *
 * Both title-case (e.g. `"NodeNext"`) and lower-case (e.g. `"nodenext"`) are
 * accepted, matching TypeScript's own case-insensitive parsing.
 *
 * @see {@link https://www.typescriptlang.org/tsconfig#module}
 */
export type TsConfigModule = CaseInsensitive<
  | 'None'
  | 'CommonJS'
  | 'AMD'
  | 'UMD'
  | 'System'
  | 'ES6'
  | 'ES2015'
  | 'ES2020'
  | 'ES2022'
  | 'ESNext'
  | 'Node16'
  | 'Node18'
  | 'Node20'
  | 'NodeNext'
  | 'Preserve'
>;

/**
 * Valid values for the TypeScript `compilerOptions.moduleResolution` setting.
 *
 * Both title-case (e.g. `"NodeNext"`) and lower-case (e.g. `"nodenext"`) are
 * accepted, matching TypeScript's own case-insensitive parsing.
 *
 * @see https://www.typescriptlang.org/tsconfig#moduleResolution
 */
export type TsConfigModuleResolution = CaseInsensitive<
  'Classic' | 'Node' | 'Node10' | 'Node16' | 'NodeNext' | 'Bundler'
>;

export interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  catalog?: Record<string, string>;
  catalogs?: Record<string, Record<string, string>>;
  resolvedVersions?: Record<string, string>;
}

export interface GeneratorSchema {
  name: string;
  model: string;
  imports: GeneratorImport[];
  dependencies?: string[];
  schema?: OpenApiSchemaObject;
  // Optional for compatibility with callers constructing GeneratorSchema;
  // production generators set it before route-aware schema writing.
  kind?: GeneratedSchemaKind;
  factory?: string;
  factoryImports?: GeneratorImport[];
  factoryMode?: FactoryMethodsMode;
  /** The key under `components.schemas` this declaration is generated from. */
  componentName?: string;
}

export interface GeneratorImport {
  readonly name: string;
  readonly schemaName?: string;
  readonly isZodSchema?: boolean;
  readonly isConstant?: boolean;
  readonly alias?: string;
  readonly default?: boolean;
  readonly values?: boolean;
  readonly syntheticDefaultImport?: boolean;
  readonly namespaceImport?: boolean;
  readonly importPath?: string;
  // True when this import points at a generated schema-level faker factory
  // (e.g. `getPetMock`). The mock-file writer routes it to
  // `<schemas-dir>/index.faker` instead of `<schemas-dir>/<schemaName>`.
  readonly schemaFactory?: boolean;
  // Zod-schemas mode: the base schema identifier whose `.zod` file declares
  // this binding. Set on `${name}Output` type-alias imports so per-file
  // (`indexFiles: false`) layouts route them to the base schema's file
  // instead of a nonexistent `<name>.zod` one.
  readonly zodBaseName?: string;
}

export interface GeneratorDependency {
  readonly exports: readonly GeneratorImport[];
  readonly dependency: string;
}

export interface GeneratorApiResponse {
  operations: GeneratorOperations;
  schemas: GeneratorSchema[];
}

export type GeneratorOperations = Record<string, GeneratorOperation>;

// A single generator's accumulated mock output, keyed by the generator's
// `OutputMockType`. Writers iterate over `GeneratorTarget.mockOutputs` to
// emit one file per entry (e.g. `<file>.msw.ts` and `<file>.faker.ts`).
export type StrictMockSchemaKind = 'object' | 'alias' | 'binary';

export interface GeneratorMockOutput {
  type: OutputMockType;
  implementation: string;
  imports: GeneratorImport[];
  strictMockSchemaTypeNames?: string[];
  strictMockSchemaKinds?: Record<string, StrictMockSchemaKind>;
}

export interface GeneratorMockOutputFull {
  type: OutputMockType;
  implementation: {
    function: string;
    handler: string;
    handlerName: string;
  };
  imports: GeneratorImport[];
  strictMockSchemaTypeNames?: string[];
  strictMockSchemaKinds?: Record<string, StrictMockSchemaKind>;
}

export interface GeneratorTarget {
  imports: GeneratorImport[];
  implementation: string;
  mockOutputs: GeneratorMockOutput[];
  mutators?: GeneratorMutator[];
  clientMutators?: GeneratorMutator[];
  formData?: GeneratorMutator[];
  formUrlEncoded?: GeneratorMutator[];
  paramsSerializer?: GeneratorMutator[];
  paramsFilter?: GeneratorMutator[];
  fetchReviver?: GeneratorMutator[];
  sharedTypes?: SharedTypeDeclaration[];
  sharedExports?: SharedExports;
  /** Name of the tag's MSW handler list (`get<Title>Mock`), re-exported by the mock index. */
  mockHandlersName?: string;
}

export interface GeneratorTargetFull {
  imports: GeneratorImport[];
  implementation: string;
  mockOutputs: GeneratorMockOutputFull[];
  mutators?: GeneratorMutator[];
  clientMutators?: GeneratorMutator[];
  formData?: GeneratorMutator[];
  formUrlEncoded?: GeneratorMutator[];
  paramsSerializer?: GeneratorMutator[];
  paramsFilter?: GeneratorMutator[];
  fetchReviver?: GeneratorMutator[];
  sharedTypes?: SharedTypeDeclaration[];
}

export interface GeneratorOperation {
  imports: GeneratorImport[];
  implementation: string;
  mockOutputs: GeneratorMockOutputFull[];
  tags: string[];
  mutator?: GeneratorMutator;
  clientMutators?: GeneratorMutator[];
  formData?: GeneratorMutator;
  formUrlEncoded?: GeneratorMutator;
  paramsSerializer?: GeneratorMutator;
  paramsFilter?: GeneratorMutator;
  fetchReviver?: GeneratorMutator;
  operationName: string;
  /** Resolved Axios URL-helper name when the output client emits one. */
  urlHelperName?: string;
  types?: {
    result: (title?: string) => string;
  };
}

/**
 * One operation's slice of a tag bucket, produced by
 * `generateTargetForTagsOperations` for the `tags-operations` /
 * `tags-operations-split` modes. Unlike `GeneratorTargetFull`, the
 * implementation here is never merged with sibling operations — each
 * operation keeps its own header/footer-wrapped implementation so it can be
 * written to its own file.
 */
export interface GeneratorOperationTarget {
  operationName: string;
  imports: GeneratorImport[];
  implementation: string;
  mockOutputs: GeneratorMockOutput[];
  mockOutputsFull: GeneratorMockOutputFull[];
  mutators?: GeneratorMutator[];
  clientMutators?: GeneratorMutator[];
  formData?: GeneratorMutator[];
  formUrlEncoded?: GeneratorMutator[];
  paramsSerializer?: GeneratorMutator[];
  paramsFilter?: GeneratorMutator[];
  fetchReviver?: GeneratorMutator[];
}

/**
 * Shared per-tag helper block (e.g. `AwaitedInput`/`Awaited`,
 * `SecondParameter`, query-key helpers, deduplicated shared types) computed
 * once per tag so every operation file in that tag can import it instead of
 * redeclaring it.
 */
export interface GeneratorTagHelpers {
  implementation: string;
  sharedTypes?: SharedTypeDeclaration[];
  /**
   * Top-level `type` identifiers declared in `implementation`. Writers
   * import these with `import type { ... }` — a side-effect import
   * (`import './<tag>.helpers'`) never brings type names into scope.
   */
  typeNames: string[];
  /**
   * Top-level `const`/`function` identifiers declared in `implementation`
   * (e.g. a query-key helper called at runtime). These must survive as a
   * real value import, not `import type`.
   */
  valueNames: string[];
}

export interface GeneratorTagOperationsTarget {
  helpers: GeneratorTagHelpers;
  operations: GeneratorOperationTarget[];
}

export interface GeneratorVerbOptions {
  verb: Verbs;
  route: string;
  pathRoute: string;
  summary?: string;
  description?: string;
  doc: string;
  tags: string[];
  operationId: string;
  operationName: string;
  /**
   * Class-local service method name; omitted when identical to
   * {@link operationName}. Angular `httpClient` in `tags`/`tags-split` mode
   * renders one service class per tag, so only methods must be unique per
   * tag — module-level companion exports keep the output-globally unique
   * `operationName`.
   */
  methodName?: string;
  /** Resolved Axios URL-helper name when the output client emits one. */
  urlHelperName?: string;
  /**
   * Output-wide reserved schema and operation names, used to pick a
   * collision-free value alias for a schema named `Error` during runtime
   * validation.
   */
  reservedSchemaNames?: ReadonlySet<string>;
  typeName: string;
  response: GetterResponse;
  body: GetterBody;
  headers?: GetterQueryParam;
  /** Header model used by the manifest when the client has no positional header parameter. */
  manifestHeaders?: GetterQueryParam;
  queryParams?: GetterQueryParam;
  params: GetterParams;
  props: GetterProps;
  mutator?: GeneratorMutator;
  /**
   * Resolved `override.angular.httpResource.mutator`, set by the Angular client
   * for `retrievalClient: 'both'`.
   */
  httpResourceMutator?: GeneratorMutator;
  formData?: GeneratorMutator;
  formUrlEncoded?: GeneratorMutator;
  paramsSerializer?: GeneratorMutator;
  paramsFilter?: GeneratorMutator;
  fetchReviver?: GeneratorMutator;
  override: NormalizedOverrideOutput;
  deprecated?: boolean;
  originalOperation: OpenApiOperationObject;
}

export type GeneratorVerbsOptions = GeneratorVerbOptions[];

export interface GeneratorOptions {
  route: string;
  pathRoute: string;
  override: NormalizedOverrideOutput;
  context: ContextSpec;
  mock?: GlobalMockOptions | ClientMockBuilder;
  output: string;
}

export interface GeneratorClient {
  implementation: string;
  imports: GeneratorImport[];
  mutators?: GeneratorMutator[];
  /** Optional replacements for the operation's mutator bindings (e.g. local aliases). */
  mutatorOverrides?: Partial<
    Record<
      | 'mutator'
      | 'formData'
      | 'formUrlEncoded'
      | 'paramsSerializer'
      | 'paramsFilter',
      GeneratorMutator
    >
  >;
  /** When set, overrides the default verbOption.doc prepended to the implementation */
  docComment?: string;
  returnType?: (title?: string) => string;
}

export interface GeneratorMutatorParsingInfo {
  numberOfParams: number;
  returnNumberOfParams?: number;
  /**
   * The export's arity can't be read from its source (a factory call or a
   * re-export), so `numberOfParams` is the axios-style single-arg default.
   */
  isArityUnknown?: true;
  /**
   * A second argument is a type error: the TypeScript source declares one
   * parameter that is not a rest parameter, and no overloads or type
   * annotation that could allow more.
   */
  rejectsSecondArg?: true;
}
export interface GeneratorMutator {
  name: string;
  localAlias?: string;
  path: string;
  default: boolean;
  hasErrorType: boolean;
  errorTypeName: string;
  hasSecondArg: boolean;
  hasThirdArg: boolean;
  /** See {@link GeneratorMutatorParsingInfo.rejectsSecondArg}. */
  rejectsSecondArg?: true;
  /** Export that `name` renames in the file that imports it. */
  exportName?: string;
  isHook: boolean;
  bodyTypeName?: string;
  useHooks?: boolean;
  inferred?: boolean;
}

export type ClientBuilder = (
  verbOptions: GeneratorVerbOptions,
  options: GeneratorOptions,
  outputClient: OutputClient | OutputClientFunc,
  output?: NormalizedOutputOptions,
) => GeneratorClient | Promise<GeneratorClient>;

/**
 * Names that a generated file declares and that its sibling files of the same
 * kind declare identically. The barrel writer uses them to prevent TS2308.
 * See `buildBarrelReExports` for the rule.
 */
export interface SharedExports {
  /**
   * Type-only declarations. Re-exported via `export type { ... }` — kept
   * separate from {@link SharedExports.values} because a type re-exported
   * without the `type` modifier is an error under `verbatimModuleSyntax`,
   * which Angular projects enable by default.
   */
  readonly types: readonly string[];
  /** Value declarations, re-exported via `export { ... }`. */
  readonly values: readonly string[];
}

export interface ClientFileBuilder {
  path: string;
  content: string;
  /**
   * Set this to re-export the file from the `tags-split` barrel. Omit it when
   * the file is not part of the public client surface, or when the file runs
   * code at module level and an import must not start that code.
   */
  barrelExport?: boolean;
  /**
   * Declared by generators whose extra files repeat shared boilerplate. Omit
   * when a file declares nothing its siblings also declare.
   */
  sharedExports?: SharedExports;
}
export type ClientExtraFilesBuilder = (
  verbOptions: Record<string, GeneratorVerbOptions>,
  output: NormalizedOutputOptions,
  context: ContextSpec,
  // Extra files are rendered before the mode writers run, so they need this
  // map to route schema imports into the same tag subdirectories.
  schemaTagMap?: Map<string, string>,
  // For the same reason they need the routed plan: without it a file falls
  // back to the flat layout while its sibling routes, and the two disagree.
  schemaOutputPlan?: SchemaOutputPlan,
) => Promise<ClientFileBuilder[]>;

export interface SharedTypeDeclaration {
  name: string;
  exported: boolean;
  code: string;
}

export type HeaderResult = {
  implementation: string;
  transformClientImplementation?: (implementation: string) => string;
  sharedTypes?: SharedTypeDeclaration[];
  sharedExports?: SharedExports;
};

export type ClientHeaderBuilder = (params: {
  title: string;
  isRequestOptions: boolean;
  isMutator: boolean;
  noFunction?: boolean;
  isGlobalMutator: boolean;
  provideIn: boolean | 'root' | 'any';
  hasAwaitedType: boolean;
  output: NormalizedOutputOptions;
  spec?: OpenApiDocument;
  verbOptions: Record<string, GeneratorVerbOptions>;
  tag?: string;
  isDefaultTagBucket?: boolean;
  clientImplementation: string;
}) => string | HeaderResult;

export type ClientFooterBuilder = (params: {
  noFunction?: boolean | undefined;
  operationNames: string[];
  operations?: GeneratorOperation[];
  title?: string;
  hasAwaitedType: boolean;
  hasMutator: boolean;
  output?: NormalizedOutputOptions;
}) => string;

export type ClientTitleBuilder = (title: string) => string;

export type ClientDependenciesBuilder = (
  hasGlobalMutator: boolean,
  hasParamsSerializerOptions: boolean,
  packageJson?: PackageJson,
  httpClient?: OutputHttpClient,
  hasTagsMutator?: boolean,
  override?: NormalizedOverrideOutput,
  /**
   * The client implementation these imports are for, so a builder can settle a
   * question the config cannot: whether *this file* uses an export as a value.
   * Empty for callers that have no implementation to offer.
   */
  implementation?: string,
) => GeneratorDependency[];

export interface ClientMockGeneratorImplementation {
  function: string;
  handlerName: string;
  handler: string;
}

export interface ClientMockGeneratorBuilder {
  imports: GeneratorImport[];
  implementation: ClientMockGeneratorImplementation;
  strictMockSchemaTypeNames?: string[];
  strictMockSchemaKinds?: Record<string, StrictMockSchemaKind>;
}

export type ClientMockBuilder = (
  verbOptions: GeneratorVerbOptions,
  generatorOptions: GeneratorOptions,
) => ClientMockGeneratorBuilder;

/** Completes the operations of an output, in place, before they are rendered. */
export type ClientVerbOptionsResolver = (
  verbOptions: readonly GeneratorVerbOptions[],
  output: NormalizedOutputOptions,
  context: ContextSpec,
) => Promise<void>;

export interface ClientGeneratorsBuilder {
  client: ClientBuilder;
  resolveVerbOptions?: ClientVerbOptionsResolver;
  header?: ClientHeaderBuilder;
  dependencies?: ClientDependenciesBuilder;
  footer?: ClientFooterBuilder;
  title?: ClientTitleBuilder;
  extraFiles?: ClientExtraFilesBuilder;
}

export type GeneratorClients = Record<OutputClient, ClientGeneratorsBuilder>;

export interface DeclaredMediaType {
  status: string;
  /** The media type as the spec spells it. */
  contentType: string;
  hasSchema: boolean;
}

export interface DeclaredSuccess {
  /** The media types of the 2xx responses that `override.contentType` keeps. */
  mediaTypes: DeclaredMediaType[];
  /**
   * The 2xx statuses without a body. A response without content has no media
   * type to filter, so it stays here under any `override.contentType`, while
   * `types.success` can drop it. A 204 or 205 that declares only impossible
   * schemas (`false` or `not: {}`) has media types, so it needs one that the
   * filter keeps.
   */
  bodylessStatuses: string[];
}

export interface GetterResponse {
  imports: GeneratorImport[];
  definition: {
    success: string;
    errors: string;
  };
  /**
   * `override.transformer` changed `definition.success`. A client that derives
   * another type from the spec keeps this one instead.
   */
  hasCustomDefinition?: boolean;
  isBlob: boolean;
  /**
   * The built-in `Blob`, set to `globalThis.Blob` when a component named `Blob`
   * shadows it.
   */
  blobTypeName?: string;
  types: {
    success: ResReqTypesValue[];
    errors: ResReqTypesValue[];
  };
  contentTypes: string[];
  /**
   * What the 2xx responses declare. `types.success` records a response without
   * content as `application/json`, and omits most media types without a schema.
   * `getResponse` always sets it. It is optional for code that builds a
   * `GetterResponse` itself.
   */
  declaredSuccess?: DeclaredSuccess;
  /** A success response declares JSON without a schema, which `types` omits. */
  hasUntypedJson?: boolean;
  /** The JSON media types declared without a schema, for media-scoped checks. */
  untypedJsonMediaTypes?: string[];
  /**
   * Every success body is text that a client must not parse as JSON: a string,
   * XML, an event stream or ndjson. Other text with another schema, such as an
   * integer, gets its declared type from the parse.
   */
  hasOnlyRawText?: boolean;
  /**
   * Every success body is a plain text string, and no declared error needs a
   * JSON parse. Axios can then request text without changing an error body.
   * Streams and XML do not count, because axios never parses those.
   */
  hasNoParsedBody?: boolean;
  schemas: GeneratorSchema[];

  originalSchema?: OpenApiResponsesObject;
}

export interface GetterBody {
  originalSchema: OpenApiReferenceObject | OpenApiRequestBodyObject;
  imports: GeneratorImport[];
  definition: string;
  implementation: string;
  schemas: GeneratorSchema[];
  formData?: string;
  formUrlEncoded?: string;
  /**
   * Generates `formData` and `formUrlEncoded` for another name of the body
   * parameter. Rename a body through `renameBody`, which calls it.
   */
  renderForm?: (
    bodyName: string,
  ) => Pick<GetterBody, 'formData' | 'formUrlEncoded'>;
  /**
   * The error for a `formatType` value that `formData` / `formUrlEncoded`
   * can't encode, and the warnings for the ones they send through `String()`
   * for lack of `encode`, raised where a client emits that code.
   */
  formatTypeError?: string;
  formatTypeWarnings?: string[];
  contentType: string;
  isOptional: boolean;
  isBlob: boolean;
  /**
   * The rest of a body that is binary for only some of its media types, such
   * as `Pet | Blob`. `contentType` is empty for a form and for several types.
   * With `rawString`, one of several types is not JSON, so a string is sent as
   * it is and any other value as JSON.
   */
  nonBlobBody?: Pick<GetterBody, 'contentType' | 'definition'> & {
    rawString?: boolean;
  };
  /**
   * Set for a JSON body that may be a string, number, boolean or `null`.
   * `sometimes` means that the schema also admits an object or an array.
   * See `generateJsonScalarBody`.
   */
  jsonScalar?: 'always' | 'sometimes';
  /**
   * `namingConvention.properties` renames a key somewhere in the body schema,
   * so its Zod schema's parsed output no longer has the wire keys.
   */
  renamesKeys?: boolean;
  /**
   * The body schema holds `formatType` values and each has a `zod.codec`, so
   * `zod.encode` turns its Zod schema's parsed output back into wire values.
   */
  formatTypeCodecs?: boolean;
}

export interface GetterParameters {
  query: { parameter: OpenApiParameterObject; imports: GeneratorImport[] }[];
  path: { parameter: OpenApiParameterObject; imports: GeneratorImport[] }[];
  header: { parameter: OpenApiParameterObject; imports: GeneratorImport[] }[];
}

export interface GetterParam {
  name: string;
  /** Binding for a destructured path property that would shadow a helper. */
  localName?: string;
  description?: string;
  definition: string;
  implementation: string;
  default: unknown;
  required: boolean;
  /**
   * True when the spec marks the path parameter `allowReserved: true`.
   * Generators use this to skip URL-encoding the param at request time
   * (e.g. wildcard/multi-segment `{path=**}` routes under
   * `urlEncodeParameters`) (#3910).
   */
  allowReserved?: boolean;
  /**
   * The `encode` of a `formatType` value, the warning for one without it, or
   * the error for one it can't encode. Read it through `encodeRouteParameters`.
   */
  formatTypeEncoding?:
    | { encode: string; nullable?: boolean }
    | { warning: string }
    | { error: string };
  /** The `formatType` `decode` that `implementation` calls for the default. */
  defaultDecode?: string;
  imports: GeneratorImport[];
}

export type GetterParams = GetterParam[];
export interface GetterQueryParam {
  schema: GeneratorSchema;
  deps: GeneratorSchema[];
  isOptional: boolean;
  /**
   * Statements encoding the `formatType` values of a copy of the params named
   * `encodedParams`, and the warnings for values without `encode`, which go
   * through `String()`. Read it through `getQueryParamsEncoding`.
   */
  formatTypeEncoding?: { statements: string[]; warnings?: string[] };
  /**
   * Query parameters typed `Date` or `Date[]` that are sent as `YYYY-MM-DD`.
   * Read by the Axios clients, see `getAxiosParamsMembers`.
   */
  dateOnlyParams?: { name: string; isDate: boolean; isArray: boolean }[];
  paramNames?: string[];
  originalSchema?: OpenApiSchemaObject;
  requiredNullableKeys?: string[];
  /** Names of the parameters whose type is or includes boolean. */
  booleanKeys?: string[];
  /** See `getDateHeaderMembers`. Read by the Axios clients. */
  dateHeaderMembers?: string[];
  /**
   * Names of query parameters whose declared schema is non-primitive
   * (object, array of objects, or untyped). Used by Angular generators to
   * preserve these values through the default `filterParams` helper in a
   * `mutator` call instead of silently dropping them — the user's `mutator` is
   * then responsible for handling them. See issue #3326.
   */
  nonPrimitiveKeys?: string[];
  /**
   * Per-parameter serialization strategy for query params whose declared
   * schema is a plain object, derived from the OpenAPI parameter's
   * `style`/`explode` (defaulting to `form` + `explode: true` per spec).
   * Used by Angular generators' default `filterParams` helper to serialize
   * these values instead of silently dropping them, when no
   * `paramsSerializer`/`paramsFilter` is configured. See issue #3705.
   *
   * - `flatten`: `form` + `explode: true` — spread properties as top-level
   *   query params.
   * - `comma`: `form` + `explode: false` — join `prop,value` pairs with commas
   *   into a single value.
   * - `deepObject`: `deepObject` style — emit bracketed `name[prop]` keys.
   */
  objectQueryParams?: {
    key: string;
    strategy: 'flatten' | 'comma' | 'deepObject';
  }[];
  /** Raw delimiters for Angular array query parameters, keyed by parameter name. */
  arrayQueryParamDelimiters?: [string, string][];
  /**
   * Names of query parameters declared with `content`. Used by Angular
   * generators to send their objects and arrays as JSON, when no
   * `paramsSerializer`/`paramsFilter` is configured.
   */
  jsonKeys?: string[];
}

export type GetterPropType =
  | 'param'
  | 'body'
  | 'queryParam'
  | 'header'
  | 'namedPathParams';

export const GetterPropType = {
  PARAM: 'param',
  NAMED_PATH_PARAMS: 'namedPathParams',
  BODY: 'body',
  QUERY_PARAM: 'queryParam',
  HEADER: 'header',
} as const;

interface GetterPropBase {
  name: string;
  definition: string;
  implementation: string;
  default: unknown;
  required: boolean;
}

export type GetterProp = GetterPropBase &
  (
    | { type: 'namedPathParams'; destructured: string; schema: GeneratorSchema }
    | ({ type: 'param' } & Pick<GetterParam, 'description'>)
    | { type: Exclude<GetterPropType, 'namedPathParams' | 'param'> }
  );

export type GetterProps = GetterProp[];

export type SchemaType =
  | 'integer'
  | 'number'
  | 'string'
  | 'boolean'
  | 'object'
  | 'null'
  | 'array'
  | 'enum'
  | 'unknown';

export const SchemaType = {
  integer: 'integer',
  number: 'number',
  string: 'string',
  boolean: 'boolean',
  object: 'object',
  null: 'null',
  array: 'array',
  enum: 'enum',
  unknown: 'unknown',
};

export interface ScalarValue {
  value: string;
  /** Value-position initializer for objects whose properties are all constants. */
  constObjectValue?: string;
  /** Required output keys when the constant initializer also contains optional properties. */
  constObjectRequiredKeys?: string[];
  /** The object model requires at least one of its otherwise optional keys. */
  requiresDeclaredProperty?: boolean;
  /** Whether a mapped property makes the model type differ from the initializer. */
  constObjectValueHasDifferentType?: boolean;
  useTypeAlias?: boolean;
  isEnum: boolean;
  hasReadonlyProps: boolean;
  type: SchemaType;
  imports: GeneratorImport[];
  schemas: GeneratorSchema[];
  isRef: boolean;
  dependencies: string[];
  example?: unknown;
  examples?: Record<string, unknown> | unknown[];
}

export type ResolverValue = ScalarValue & {
  originalSchema: OpenApiSchemaObject;
};

export type ResReqTypesValue = ScalarValue & {
  formData?: string;
  formUrlEncoded?: string;
  renderForm?: GetterBody['renderForm'];
  formatTypeError?: string;
  formatTypeWarnings?: string[];
  isRef?: boolean;
  /** The schema is a `$ref` to a component typed `string`. */
  isStringAlias?: boolean;
  hasReadonlyProps?: boolean;
  key: string;
  contentType: string;
  originalSchema?: OpenApiSchemaObject;
  /**
   * The schema admits a top-level `null`, resolved through a `$ref`:
   * `originalSchema` keeps the reference, whose spelling names no `null`,
   * and a nullable array item does not set this (#5053).
   */
  isNullable?: boolean;
  /**
   * Media types declared beside this one without a schema. Resolution
   * drops them from the types, but a body of one still reaches the
   * client, unconstrained (#5053).
   */
  untypedMediaTypes?: string[];
  additionalRepresentations?: {
    contentType: string;
    originalSchema?: OpenApiSchemaObject;
    isNullable?: boolean;
  }[];
  /**
   * The type of each media type that the alias of a referenced response joins.
   * Set for the Angular client, for angular-query with runtime validation, and
   * with `useDatesTransform`, which converts the JSON ones.
   */
  representations?: ResReqTypesValue[];
};

/** What the global names depend on. Hand-built callers may omit the spec. */
export type GlobalTypeContext = Pick<ContextSpec, 'output'> &
  Partial<Pick<ContextSpec, 'spec'>>;

export interface FinalizeMockImplementationOptions {
  mockOptions?: Pick<MockOptions, 'required' | 'nonNullable'>;
  strictSchemaTypeNames?: readonly string[];
  strictMockSchemaKinds?: Readonly<Record<string, StrictMockSchemaKind>>;
  /** For the names of the built-ins, see `getGlobalTypeNames`. */
  context?: GlobalTypeContext;
}

export interface WriteSpecBuilder {
  operations: GeneratorOperations;
  verbOptions: Record<string, GeneratorVerbOptions>;
  /** See {@link GeneratorApiOperations.operationVerbOptions}. */
  operationVerbOptions?: GeneratorVerbOptions[];
  schemas: GeneratorSchema[];
  title: GeneratorClientTitle;
  header: GeneratorClientHeader;
  footer: GeneratorClientFooter;
  imports: GeneratorClientImports;
  importsMock: GenerateMockImports;
  /** Hoists shared strict-mock type aliases once per aggregated mock file. */
  finalizeMockImplementation?: (
    implementation: string,
    options: FinalizeMockImplementationOptions,
  ) => string;
  extraFiles: ClientFileBuilder[];
  info: OpenApiInfoObject;
  target: string;
  spec: OpenApiDocument;
  /** Schema→tag map built during API building, when `splitByTags` is on. */
  schemaTagMap?: Map<string, string>;
  /** Routed schema paths built during API building, when `routes` is set. */
  schemaOutputPlan?: SchemaOutputPlan;
}

export interface WriteModeProps {
  builder: WriteSpecBuilder;
  output: NormalizedOutputOptions;
  workspace: string;
  projectName?: string;
  header: string;
  needSchema: boolean;
  /**
   * `precedingContent` is the file content written before the schemas, and
   * `followingContent` the operations written after them.
   */
  generateSchemasInline?: (
    precedingContent?: string,
    followingContent?: string,
  ) => string;
  // Schema-to-tag map computed by `getApiBuilder` when `schemas.splitByTags` is
  // enabled. Mode writers forward it to `generateImportsForBuilder` so the
  // `indexFiles: false` branch can route each schema import into its tag
  // subdirectory instead of assuming a flat layout. `undefined` when
  // `splitByTags` is disabled, in which case routing falls back to the flat
  // layout. The `'.'` sentinel marks schemas referenced by 0 or 2+ tags
  // (shared, kept at the schemas root).
  schemaTagMap?: Map<string, string>;
  /** Route-aware schema paths prepared by the top-level writer. */
  schemaOutputPlan?: SchemaOutputPlan;
}

export interface GeneratorApiOperations {
  verbOptions: Record<string, GeneratorVerbOptions>;
  /**
   * Every operation's verb options, in generation order. Unlike `verbOptions`
   * (keyed by `operationId`), keeps each `splitByContentType` variant.
   */
  operationVerbOptions?: GeneratorVerbOptions[];
  operations: GeneratorOperations;
  schemas: GeneratorSchema[];
}

export interface GeneratorClientExtra {
  implementation: string;
  implementationMock: string;
  transformClientImplementation?: HeaderResult['transformClientImplementation'];
  sharedTypes?: SharedTypeDeclaration[];
  sharedExports?: SharedExports;
}

export type GeneratorClientTitle = (data: {
  outputClient?: OutputClient | OutputClientFunc;
  title: string;
  customTitleFunc?: (title: string) => string;
  output: NormalizedOutputOptions;
}) => Promise<GeneratorClientExtra>;

export type GeneratorClientHeader = (data: {
  outputClient?: OutputClient | OutputClientFunc;
  isRequestOptions: boolean;
  isMutator: boolean;
  isGlobalMutator: boolean;
  provideIn: boolean | 'root' | 'any';
  hasAwaitedType: boolean;
  titles: GeneratorClientExtra;
  output: NormalizedOutputOptions;
  spec?: OpenApiDocument;
  verbOptions: Record<string, GeneratorVerbOptions>;
  tag?: string;
  isDefaultTagBucket?: boolean;
  clientImplementation: string;
}) => Promise<GeneratorClientExtra>;

export type GeneratorClientFooter = (data: {
  outputClient: OutputClient | OutputClientFunc;
  operationNames: string[];
  operations?: GeneratorOperation[];
  hasMutator: boolean;
  hasAwaitedType: boolean;
  titles: GeneratorClientExtra;
  output: NormalizedOutputOptions;
}) => Promise<GeneratorClientExtra>;

export type GeneratorClientImports = (data: {
  client: OutputClient | OutputClientFunc;
  implementation: string;
  imports: readonly GeneratorDependency[];
  projectName?: string;
  hasSchemaDir: boolean;
  isAllowSyntheticDefaultImports: boolean;
  hasGlobalMutator: boolean;
  hasTagsMutator: boolean;
  hasParamsSerializerOptions: boolean;
  packageJson?: PackageJson;
  output: NormalizedOutputOptions;
}) => Promise<string>;

export type GenerateMockImports = (data: {
  implementation: string;
  imports: readonly GeneratorDependency[];
  projectName?: string;
  hasSchemaDir: boolean;
  isAllowSyntheticDefaultImports: boolean;
  options?: GlobalMockOptions;
}) => string;

export type GeneratorApiBuilder = GeneratorApiOperations & {
  title: GeneratorClientTitle;
  header: GeneratorClientHeader;
  footer: GeneratorClientFooter;
  imports: GeneratorClientImports;
  importsMock: GenerateMockImports;
  /** Hoists shared strict-mock type aliases once per aggregated mock file. */
  finalizeMockImplementation?: (
    implementation: string,
    options: FinalizeMockImplementationOptions,
  ) => string;
  extraFiles: ClientFileBuilder[];
  /** See {@link WriteSpecBuilder.schemaTagMap}. */
  schemaTagMap?: Map<string, string>;
  /** See {@link WriteSpecBuilder.schemaOutputPlan}. */
  schemaOutputPlan?: SchemaOutputPlan;
};

export class ErrorWithTag extends Error {
  tag: string;
  constructor(message: string, tag: string, options?: ErrorOptions) {
    super(message, options);
    this.tag = tag;
  }
}

// OpenAPI type aliases. Intended to make it easier to swap to OpenAPI v3.2 in the future
import type {
  ComponentsObject,
  Document,
  EncodingObject,
  ExampleObject,
  InfoObject,
  MediaTypeObject,
  MultiTypeObject,
  OperationObject,
  ParameterObject,
  ParameterWithContentObject,
  ParameterWithSchemaObject,
  PathItemObject,
  PathsObject,
  PrimitiveSchemaType,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
  ResponsesObject,
  SchemaObject,
  SchemaReferenceType,
  ServerObject,
} from '@scalar/openapi-types/3.1';

export type OpenApiDocument = Document;
export type OpenApiSchemaObject = SchemaObject;
/**
 * Schema Object excluding JSON Schema boolean schemas (`true` / `false`).
 * - `true` - meaning any value allowed
 * - `false` - meaning no value allowed
 */
export type OpenApiNonBooleanSchemaObject = Exclude<
  OpenApiSchemaObject,
  boolean
>;
export type OpenApiSchemasObject = Record<string, OpenApiSchemaObject>;
export type OpenApiReferenceObject = ReferenceObject;
export type OpenApiComponentsObject = ComponentsObject;
export type OpenApiPathsObject = PathsObject;
/** Adds the `query` operation of OpenAPI 3.2, which the 3.1 types lack. */
export type OpenApiPathItemObject = PathItemObject & {
  query?: OperationObject;
};
export type OpenApiResponsesObject = ResponsesObject;
export type OpenApiResponseObject = ResponseObject;
export type OpenApiParameterObject = ParameterObject;
export type OpenApiRequestBodyObject = RequestBodyObject;
export type OpenApiInfoObject = InfoObject;
export type OpenApiExampleObject = ExampleObject;
export type OpenApiOperationObject = OperationObject;
export type OpenApiMediaTypeObject = MediaTypeObject;
export type OpenApiEncodingObject = EncodingObject;
export type OpenApiServerObject = ServerObject;
export type OpenApiPrimitiveSchemaType = PrimitiveSchemaType;
export type OpenApiParameterWithSchemaObject = ParameterWithSchemaObject;
export type OpenApiParameterWithContentObject = ParameterWithContentObject;
export type OpenApiMultiTypeObject = MultiTypeObject;
export type OpenApiSchemaReference<TValue> = SchemaReferenceType<TValue>;
