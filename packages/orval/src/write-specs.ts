import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { styleText } from 'node:util';

import {
  type ContextSpec,
  conventionName,
  createSuccessMessage,
  type FakerMockOptions,
  fixCrossDirectoryImports,
  fixRegularSchemaImports,
  generateDependencyImports,
  generateInlineModelsWithImports,
  rebaseRelativeImportPaths,
  generateMutator,
  getContentMapperSchemasImportPath,
  getFileInfo,
  type GeneratedFileTransform,
  getGeneratedFileCheck,
  getImportExtension,
  getReferencedIdentifiers,
  getFakerEntry,
  getMockFileExtensionByTypeName,
  generateSingleMode,
  getSchemasImportPath,
  isFunction,
  isObject,
  isString,
  type NormalizedOptions,
  OutputMockType,
  OutputMode,
  pascal,
  readGeneratedFile,
  resolveInstalledVersion,
  splitSchemasByType,
  SupportedFormatter,
  stripFileExtension,
  hasSchemaDefinition,
  upath,
  warnAmbiguousBarrelExports,
  withGeneratedFileTransform,
  writeFixtures,
  writeGeneratedFile,
  writeOperationManifest,
  writeRoutedSchemas,
  writeSchemas,
  writeSchemasTagsSplit,
  writeSingleMode,
  type WriteSpecBuilder,
  writeSplitMode,
  writeSplitTagsMode,
  writeTagsMode,
  writeTagsOperationsMode,
  writeTagsOperationsSplitMode,
  type NormalizedOutputOptions,
  type WorkspaceExportsFn,
  type WriteModeProps,
} from '@orval/core';
import { execa, ExecaError } from 'execa';
import type { OptionsReader, TypeDocOptions } from 'typedoc';

import { createStdinFormatterTransform } from './formatters/external';
import {
  createPrettierFileTransform,
  formatWithPrettier,
} from './formatters/prettier';
import { logger } from './logger';
import {
  executeHook,
  readReExportSpecifiers,
  reconcileWorkspaceBarrel,
} from './utils';
import { getHeader } from './utils/header';
import { namesAFile } from './utils/options';

// The Zod writers form a self-contained chunk. Load them only for Zod schema
// output so ordinary client generation does not evaluate their dependencies.
let zodWritersModuleCache:
  | Promise<typeof import('./write-zod-specs')>
  | undefined;

const loadZodWriters = () =>
  (zodWritersModuleCache ??= import('./write-zod-specs'));

async function runExternalFormatter(
  bin: string,
  args: string[],
): Promise<void> {
  try {
    await execa(bin, args);
  } catch (error) {
    if (error instanceof ExecaError && error.code === 'ENOENT') {
      logger.warn(`${bin} not found`);
    } else {
      logger.warn(error);
    }
  }
}

export async function runFormatter(
  formatter: SupportedFormatter | undefined,
  paths: string[],
): Promise<void> {
  // Without paths, biome and oxfmt format the whole working directory.
  if (paths.length === 0) return;

  switch (formatter) {
    case SupportedFormatter.PRETTIER: {
      await formatWithPrettier(paths);
      break;
    }
    case SupportedFormatter.BIOME: {
      await runExternalFormatter(SupportedFormatter.BIOME, [
        'check',
        '--write',
        ...paths,
      ]);
      break;
    }
    case SupportedFormatter.OXFMT: {
      await runExternalFormatter(SupportedFormatter.OXFMT, paths);
      break;
    }
  }
}

const DOCS_MARKDOWN_PLUGIN = 'typedoc-plugin-markdown';
const DOCS_MARKDOWN_THEME = 'markdown';

const TYPEDOC_TYPESCRIPT_7_ISSUE =
  'https://github.com/TypeStrong/typedoc/issues/3098';

/**
 * The message for a failed TypeDoc import. TypeDoc does not support
 * TypeScript 7 yet, which ships without the compiler API TypeDoc loads, so
 * that case gets its own message instead of the install hint.
 *
 * @param typescriptVersion The `typescript` version TypeDoc resolves, if any.
 */
export function getTypedocImportErrorMessage(
  typescriptVersion: string | undefined,
): string {
  const major = Number(typescriptVersion?.split('.')[0]);
  if (major >= 7) {
    return `The \`docs\` output option uses TypeDoc, which does not support TypeScript 7 yet (found typescript@${typescriptVersion}). Use TypeScript 6 to generate docs. See ${TYPEDOC_TYPESCRIPT_7_ISSUE}`;
  }
  return `Install \`typedoc\` and \`${DOCS_MARKDOWN_PLUGIN}\` to use the \`docs\` output option.`;
}

/** The `typescript` version TypeDoc resolves, when TypeDoc is installed. */
function getTypedocTypeScriptVersion(): string | undefined {
  try {
    const typedocDir = path.dirname(
      createRequire(import.meta.url).resolve('typedoc/package.json'),
    );
    return resolveInstalledVersion('typescript', typedocDir);
  } catch {
    return undefined;
  }
}

/**
 * `typedoc` and `typedoc-plugin-markdown` are optional peer dependencies: only
 * `output.docs` needs them, so projects that never generate docs don't have to
 * install or resolve them.
 */
async function importTypedoc(): Promise<typeof import('typedoc')> {
  try {
    return await import('typedoc');
  } catch (error) {
    throw new Error(
      getTypedocImportErrorMessage(getTypedocTypeScriptVersion()),
      { cause: error },
    );
  }
}

export function getDocsTypedocOptions(
  entryPoints: string[],
  config: Partial<TypeDocOptions>,
): Partial<TypeDocOptions> {
  const plugin = config.plugin ?? [];

  const options: Partial<TypeDocOptions> = {
    entryPoints,
    // Skip TypeScript diagnostics on the consuming project: TypeDoc would
    // otherwise pick up the user's tsconfig and surface errors from files
    // unrelated to the generated entry points (e.g. a demo `App.tsx`
    // with an unused `React` default import under the new JSX transform —
    // see #3338). User-overridable via the `docs` option below.
    skipErrorChecking: true,
    // Quiet during bootstrap (plugin load, entry-point globs). Applied here
    // rather than after `bootstrapWithPlugins` so TypeDoc never prints. The
    // `docs` option below can still raise it.
    logLevel: 'None',
    // Set the custom config location if it has been provided.
    ...config,
    plugin: plugin.includes(DOCS_MARKDOWN_PLUGIN)
      ? plugin
      : [DOCS_MARKDOWN_PLUGIN, ...plugin],
  };

  // TypeDoc treats entry points as globs and rejects Windows separators.
  if (options.entryPoints) {
    options.entryPoints = options.entryPoints.map((entryPoint) =>
      upath.toUnix(entryPoint),
    );
  }

  return options;
}

/**
 * Gives the TypeDoc output for a theme. The markdown plugin makes markdown the
 * default output, thus all other themes must use the html output.
 */
export function getDocsOutputName(theme: unknown): 'html' | 'markdown' {
  return theme === DOCS_MARKDOWN_THEME ? 'markdown' : 'html';
}

/**
 * Builds a TypeDoc `OptionsReader` that guarantees `typedoc-plugin-markdown`
 * stays in the resolved `plugin` list, no matter what a user-supplied
 * `configPath` config file declares.
 *
 * TypeDoc's `Application.bootstrapWithPlugins` applies the options we pass
 * in *before* running its option readers (`Options.read`), and one of those
 * readers (`TypeDocReader`) unconditionally overwrites the `plugin` option
 * with whatever the config file specifies. Since plugin loading
 * (`loadPlugins`) happens right after `Options.read` and before our options
 * are re-applied, a config file that supplies its own `plugin` array without
 * `typedoc-plugin-markdown` would otherwise silence the plugin entirely for
 * the run that matters, even though `getDocsTypedocOptions` re-injects it
 * into the *final* options object.
 *
 * Readers are processed in ascending `order`, and a later reader's
 * `setValue` call wins outright — there's no merge. Registering this reader
 * with the highest possible order makes it run after every built-in reader
 * (`typedoc.json`/`typedoc.js`, `package.json`, `tsconfig.json`), so it has
 * the final say before `loadPlugins` reads the resolved value.
 */
export function createMarkdownPluginReader(): OptionsReader {
  return {
    name: 'orval-ensure-markdown-plugin',
    order: Number.MAX_SAFE_INTEGER,
    supportsPackages: false,
    read(container) {
      const current: string[] = container.isSet('plugin')
        ? (container.getValue('plugin') as string[])
        : [];

      if (!current.includes(DOCS_MARKDOWN_PLUGIN)) {
        container.setValue('plugin', [...current, DOCS_MARKDOWN_PLUGIN]);
      }
    },
  };
}

function getComparableFilePath(filePath: string): string {
  const resolvedPath = path.resolve(filePath);
  let comparablePath = resolvedPath;

  try {
    comparablePath = fs.realpathSync(resolvedPath);
  } catch (error) {
    // The workspace index file may not exist yet on a first-generation run,
    // so realpathSync throws ENOENT. Fall back to the resolved path.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  // Platform heuristic: win32 and darwin are case-insensitive by default.
  // Linux is case-sensitive even when a case-insensitive filesystem could
  // theoretically be mounted. We intentionally do not try to cover that.
  const isPlatformCaseIndependent =
    process.platform === 'win32' || process.platform === 'darwin';
  return isPlatformCaseIndependent
    ? comparablePath.toLowerCase()
    : comparablePath;
}

function excludeFilePath(
  filePaths: string[],
  filePathToExclude: string,
): string[] {
  const comparablePathToExclude = getComparableFilePath(filePathToExclude);
  const comparableFilePaths = filePaths.map((filePath) => ({
    filePath,
    comparablePath: getComparableFilePath(filePath),
  }));

  return comparableFilePaths
    .filter(({ comparablePath }) => comparablePath !== comparablePathToExclude)
    .map(({ filePath }) => filePath);
}

/**
 * Add re-export of operation schemas from the main schemas index file.
 * Handles the case where the index file doesn't exist (no regular schemas).
 *
 * NOTE: `operationSchemasPath` is a directory, so under NodeNext the re-export
 * would need an `/index.js` suffix rather than a bare `.js`. That directory-
 * import case is tracked separately and intentionally left as-is here.
 */
async function addOperationSchemasReExport(
  schemaPath: string,
  operationSchemasPath: string,
  header: string,
): Promise<void> {
  const schemaIndexPath = path.join(schemaPath, `index.ts`);
  const esmImportPath = upath.getRelativeImportPath(
    schemaIndexPath,
    operationSchemasPath,
  );
  const exportLine = `export * from '${esmImportPath}';\n`;

  const existingContent = await readGeneratedFile(schemaIndexPath);

  if (existingContent !== undefined) {
    // Append the re-export only if it isn't already declared. The presence
    // check reuses the shared barrel specifier reader so quote style can't
    // cause duplicates (#3756).
    if (!readReExportSpecifiers(existingContent).has(esmImportPath)) {
      await writeGeneratedFile(schemaIndexPath, existingContent + exportLine);
    }
  } else {
    // Create index with header if file doesn't exist (no regular schemas case)
    const content =
      header && header.trim().length > 0
        ? `${header}\n${exportLine}`
        : exportLine;
    await writeGeneratedFile(schemaIndexPath, content);
  }
}

/**
 * Emit `<schemas-dir>/index.faker.ts` (or `<output-root>/schemas.faker.ts`
 * when `output.schemas` is not configured) when a faker generator entry has
 * `schemas: true`. Each `components/schemas` entry becomes a
 * `get<SchemaName>Mock(overrides)` factory in the file. Returns the written
 * file path so callers can include it in formatter / hook runs, or
 * `undefined` if no file was written.
 */
async function writeFakerSchemaMocks(
  builder: WriteSpecBuilder,
  options: NormalizedOptions,
  header: string,
  schemaTagMap?: Map<string, string>,
): Promise<string | undefined> {
  const { output } = options;
  // Pick the opted-in faker entry directly. The duplicate-type guard in
  // `normalizeMocksOption` keeps this unambiguous today, and finding by
  // `schemas: true` also makes the intent obvious if that guard ever
  // loosens (so a `faker({ schemas: false })` entry can't accidentally
  // win the lookup).
  const fakerEntry = output.mock.generators.find(
    (g): g is FakerMockOptions =>
      !isFunction(g) && g.type === OutputMockType.FAKER && g.schemas === true,
  );
  if (!fakerEntry) {
    return undefined;
  }

  const schemasWithDef = builder.schemas.filter(hasSchemaDefinition);
  if (schemasWithDef.length === 0) {
    return undefined;
  }

  const context: ContextSpec = {
    spec: builder.spec,
    target: builder.target,
    workspace: '',
    output,
  };

  const {
    implementation,
    imports,
    strictMockSchemaTypeNames,
    strictMockSchemaKinds,
  } = (await import('@orval/mock')).generateFakerForSchemas(
    schemasWithDef,
    context,
    fakerEntry,
  );

  if (!implementation.trim()) {
    return undefined;
  }

  const finalizedImplementation = builder.finalizeMockImplementation
    ? builder.finalizeMockImplementation(implementation, {
        mockOptions: output.override.mock,
        strictSchemaTypeNames: strictMockSchemaTypeNames,
        strictMockSchemaKinds,
      })
    : implementation;

  let filePath: string;
  let schemaImportPath: string | undefined;
  const fileExtension = output.fileExtension || '.ts';
  const importExtension = getImportExtension(fileExtension, output.tsconfig);
  const schemasDir = isString(output.schemas)
    ? output.schemas
    : output.schemas?.path;
  // `schemasPath` moves the factories out of the schemas directory, so the
  // schema types come from the schemas package or a path back into it.
  const isRelocated = !!schemasDir && !!fakerEntry.schemasPath;

  if (schemasDir && fakerEntry.schemasPath) {
    filePath = path.join(fakerEntry.schemasPath, `index.faker${fileExtension}`);
    schemaImportPath =
      getSchemasImportPath(output.schemas) ??
      upath.relativeSafe(fakerEntry.schemasPath, schemasDir);
  } else if (schemasDir) {
    filePath = path.join(schemasDir, `index.faker${fileExtension}`);
    schemaImportPath = '.';
  } else {
    const targetInfo = output.target
      ? getFileInfo(output.target, { extension: fileExtension })
      : undefined;
    const dir = targetInfo?.dirname ?? process.cwd();
    filePath = path.join(dir, `schemas.faker${fileExtension}`);
    // Without a dedicated schemas dir we have no separate types file to
    // import from; the factories will reference inline types declared in
    // the main output target, or the spec under `contentMapper.schemas`.
    // Append `getImportExtension` so NodeNext / Node16 module resolution gets
    // the required local-file extension.
    schemaImportPath =
      getContentMapperSchemasImportPath(output, filePath) ??
      (targetInfo
        ? `./${targetInfo.filename}${getImportExtension(
            fileExtension,
            output.tsconfig,
          )}`
        : undefined);
  }

  // Route every schema-related import (both type-only and runtime value
  // forms) onto the resolved schema path. Both `import { Foo }` and
  // `import type { Foo }` come from the same module here, so we treat
  // them uniformly — `generateDependencyImports` splits values vs types
  // back out into separate `import` / `import type` lines as needed.
  //
  // When `indexFiles` is true the schemas root barrel (`.`) covers every
  // schema, so all imports can route there. When `indexFiles` is false the
  // root barrel is not generated, so each import must resolve to its actual
  // file. With `splitByTags: true` that file lives under a per-tag
  // subdirectory (`./<tag>/<file>`) for tag-scoped schemas, or at the
  // schemas root (`./<file>`) for shared schemas. Schema-factory imports
  // (`get<X>Mock` from peer factories) are local to this consolidated file
  // and always resolve to `'.'`.
  const isZodSchemaOutput =
    isObject(output.schemas) && output.schemas.type === 'zod';
  const schemaSuffix = isZodSchemaOutput ? '.zod' : '';

  // Build a pascal-cased-name → import path lookup so the consolidated file
  // can route each schema type import to its on-disk location. The map is
  // only populated when per-file routing is required (no root barrel); when
  // `indexFiles: true` every entry maps to `'.'` and the lookup short-circuits.
  const isRelativeSchemaImport = !!schemaImportPath?.startsWith('.');
  const perSchemaImportPath = new Map<string, string>();
  if (isRelativeSchemaImport && !output.indexFiles && schemasDir) {
    for (const schema of builder.schemas) {
      const tsName = pascal(schema.name);
      const fileName = conventionName(schema.name, output.namingConvention);
      const tagDir = schemaTagMap?.get(schema.name);
      const tagSegment = tagDir && tagDir !== '.' ? `${tagDir}/` : '';
      perSchemaImportPath.set(
        tsName,
        `${schemaImportPath}/${tagSegment}${fileName}${schemaSuffix}${importExtension}`,
      );
    }
  } else if (isRelocated && isRelativeSchemaImport && importExtension) {
    // A directory specifier only resolves through the barrel file under
    // NodeNext / Node16.
    schemaImportPath = `${schemaImportPath}/index${importExtension}`;
  }

  const reroutedImports = imports.map((imp) => {
    if (imp.importPath) return imp;
    if (imp.schemaFactory) return { ...imp, importPath: '.' };
    const resolved = perSchemaImportPath.get(imp.name);
    if (resolved) return { ...imp, importPath: resolved };
    return { ...imp, importPath: schemaImportPath };
  });

  // `generateDependencyImports` expects a list of `{ exports, dependency }`
  // groups (one per source module). Bucket all rerouted imports by their
  // resolved `importPath` so each module emits a single `import type { ... }`
  // line.
  const grouped = new Map<string, typeof reroutedImports>();
  for (const imp of reroutedImports) {
    const key = imp.importPath ?? '';
    if (!key) continue;
    const bucket = grouped.get(key) ?? [];
    bucket.push(imp);
    grouped.set(key, bucket);
  }

  const importsHeader = generateDependencyImports(
    finalizedImplementation,
    [
      {
        exports: [{ name: 'faker', values: true }],
        dependency: fakerEntry.locale
          ? `@faker-js/faker/locale/${fakerEntry.locale}`
          : '@faker-js/faker',
      },
      ...[...grouped.entries()].map(([dependency, exports]) => ({
        exports,
        dependency,
      })),
    ],
    undefined,
    !!output.schemas,
    false,
  );

  const content = `${header}${importsHeader}\n\n${finalizedImplementation}`;
  await writeGeneratedFile(filePath, content);
  return filePath;
}

const EXPORTED_NAME_RE = /^export\s+(?:const|function)\s+(\w+)/gm;

/**
 * Re-exports the relocated schema factories from the faker barrel when
 * `schemasPath` sits inside the faker directory, so the faker group exposes
 * them too. Names an operation mock already exports are left out: two
 * re-exports of one name break the barrel (TS2308).
 */
async function reexportFakerSchemaFactories(
  output: NormalizedOutputOptions,
  factoriesPath: string,
): Promise<void> {
  const faker = getFakerEntry(output.mock);
  if (!output.mock.indexMockFiles || !faker?.path || !faker.schemasPath) {
    return;
  }
  if (upath.relativeSafe(faker.path, faker.schemasPath).startsWith('..')) {
    return;
  }

  const fileExtension = output.fileExtension || '.ts';
  const importExtension = getImportExtension(fileExtension, output.tsconfig);
  // A spec without operations gets no faker barrel from the mode writers, so
  // start from an empty one.
  const barrelPath = path.join(faker.path, `index.faker${fileExtension}`);
  const barrel = (await readGeneratedFile(barrelPath)) ?? '';
  const taken = new Set<string>();
  for (const specifier of readReExportSpecifiers(barrel)) {
    const modulePath = path.resolve(
      faker.path,
      importExtension && specifier.endsWith(importExtension)
        ? specifier.slice(0, -importExtension.length)
        : specifier,
    );
    const content =
      (await readGeneratedFile(`${modulePath}${fileExtension}`).catch(
        () => '',
      )) ?? '';
    for (const match of content.matchAll(EXPORTED_NAME_RE)) {
      taken.add(match[1]);
    }
  }

  const factories = (await readGeneratedFile(factoriesPath)) ?? '';
  const names = [...factories.matchAll(EXPORTED_NAME_RE)]
    .map((match) => match[1])
    .filter((name) => !taken.has(name));

  const specifier =
    stripFileExtension(
      upath.getRelativeImportPath(barrelPath, factoriesPath, true),
      fileExtension,
    ) + importExtension;
  // Replace the named re-export a previous run left behind, so added
  // factories show up and removed ones go away.
  const withoutFactories = barrel
    .split(/\r?\n/)
    .filter((line) => !isNamedReExportOf(line, specifier))
    .join('\n');
  const next =
    names.length > 0
      ? `${withoutFactories}${withoutFactories && !withoutFactories.endsWith('\n') ? '\n' : ''}export { ${names.join(', ')} } from '${specifier}';\n`
      : withoutFactories;
  if (next === barrel) return;
  await writeGeneratedFile(barrelPath, next);
}

function isNamedReExportOf(line: string, specifier: string): boolean {
  const match =
    /^\s*export\s*\{[^}]*\}\s*from\s*['"]([^'"]+)['"]\s*;?\s*$/.exec(line);
  return match?.[1] === specifier;
}

function isSchemaValidatorClient(
  client: NormalizedOptions['output']['client'],
): boolean {
  return client === 'zod' || client === 'effect' || client === 'valibot';
}

function shouldGenerateValibotSchemasInline(
  output: NormalizedOptions['output'],
  spec: WriteSpecBuilder['spec'],
): boolean {
  // Operations reference the constants by name, so they are written next to
  // the operations. Without components no file is written.
  return (
    output.client === 'valibot' &&
    !output.schemas &&
    output.override.valibot.generateReusableSchemas &&
    Object.keys(spec.components?.schemas ?? {}).length > 0
  );
}

function shouldGenerateEffectSchemasInline(
  output: NormalizedOptions['output'],
  operations: WriteSpecBuilder['operations'],
): boolean {
  // Operations reference the constants by name, so they are written next to
  // the operations. Without an imported component no file is written.
  return (
    output.client === 'effect' &&
    !output.schemas &&
    output.override.effect.generateReusableSchemas &&
    Object.values(operations).some(({ imports }) =>
      imports.some(({ values, schemaName }) => values && schemaName),
    )
  );
}

function shouldGenerateZodSchemasInline(
  output: NormalizedOptions['output'],
  hasOperations: boolean,
): boolean {
  if (output.client !== 'zod' || output.schemas) {
    return false;
  }
  // With `generateReusableSchemas`, operations reference component schemas by
  // name, so the component definitions must be emitted inline alongside the
  // operations (otherwise the references are dangling). Without the flag,
  // operations inline their own schemas, so we only emit the component
  // schemas inline when there are no operations.
  // `NormalizedOutputOptions` types this as a required `boolean`, so use it
  // directly (a `=== true` compare trips no-unnecessary-boolean-literal-compare).
  if (output.override.zod.generateReusableSchemas) {
    return true;
  }
  return !hasOperations;
}

function shouldGenerateSchemas(
  output: NormalizedOptions['output'],
  hasOperations: boolean,
  builder: WriteSpecBuilder,
): boolean {
  // The content mapper serves the models from the spec.
  if (output.contentMapper?.schemas) return false;
  return (
    (!output.schemas && !isSchemaValidatorClient(output.client)) ||
    shouldGenerateZodSchemasInline(output, hasOperations) ||
    shouldGenerateValibotSchemasInline(output, builder.spec) ||
    shouldGenerateEffectSchemasInline(output, builder.operations)
  );
}

function applyWorkspaceExports(
  workspaceExports: WorkspaceExportsFn,
  generatedExports: string[],
): string[] {
  const result = workspaceExports([...generatedExports]);
  if (!Array.isArray(result) || !result.every((s) => isString(s))) {
    throw new TypeError(
      '`output.workspaceExports` must return an array of module specifiers',
    );
  }
  return [...new Set(result)];
}

function getImplementationPathsForIndex(
  output: NormalizedOutputOptions,
  implementationPaths: string[],
  indexFile: string,
) {
  const shouldExcludeSelf = output.indexFiles;
  const paths = shouldExcludeSelf
    ? excludeFilePath(implementationPaths, indexFile)
    : implementationPaths;

  // When the workspace barrel is colocated with the implementation file in
  // split mode, the generated sibling schemas file (e.g. 'index.schemas.ts')
  // should not be re-exported — the implementation already imports from it.
  // Only exclude the auto-generated sibling derived from the target stem;
  // a user-configured output.schemas dir is a separate concern.
  // A schemas-only output has no target and so no target-derived files.
  if (!output.target) {
    return paths;
  }

  const isSplitModeWithColocatedTarget =
    shouldExcludeSelf &&
    output.mode === OutputMode.SPLIT &&
    getComparableFilePath(output.target) === getComparableFilePath(indexFile);

  if (isSplitModeWithColocatedTarget) {
    const targetInfo = getFileInfo(output.target, {
      extension: output.fileExtension,
    });
    const defaultSiblingSchemas = path.join(
      targetInfo.dirname,
      `${targetInfo.filename}.schemas${output.schemaFileExtension}`,
    );
    return excludeFilePath(paths, defaultSiblingSchemas);
  }

  // tags-operations and tags-operations-split produce a root barrel
  // (dirname/index<ext>) plus per-tag barrels and individual operation files.
  // The workspace index must only re-export the root barrel (and the global
  // schemas file when present) — re-exporting individual operation files,
  // per-tag barrels, helper files, and per-operation schema files causes
  // TS2308 ambiguous-reexport errors because many types appear in multiple
  // files simultaneously (shared helpers across tags; shared schemas across
  // operations).
  const isTagsOperationsMode =
    output.mode === OutputMode.TAGS_OPERATIONS ||
    output.mode === OutputMode.TAGS_OPERATIONS_SPLIT;

  if (!isTagsOperationsMode || !shouldExcludeSelf) {
    return paths;
  }

  const targetInfo = getFileInfo(output.target, {
    extension: output.fileExtension,
  });
  const rootBarrel = path.join(
    targetInfo.dirname,
    `index${output.fileExtension}`,
  );
  const globalSchemas = path.join(
    targetInfo.dirname,
    `${targetInfo.filename}.schemas${output.schemaFileExtension}`,
  );

  return paths.filter(
    (p) =>
      getComparableFilePath(p) === getComparableFilePath(rootBarrel) ||
      getComparableFilePath(p) === getComparableFilePath(globalSchemas),
  );
}

/** Coordinates schema, operation, mock, and client generation for one spec. */
/** The one module `schemas.type: 'valibot' | 'effect'` writes: the path itself when it names a file. */
function getSchemasModulePath(schemasPath: string, extension: string): string {
  return namesAFile(schemasPath)
    ? schemasPath
    : path.join(schemasPath, `index${extension}`);
}

/** The library of the one schemas module `schemas.type` writes, if it does. */
function getSchemasModuleType(
  output: NormalizedOptions['output'],
): 'valibot' | 'effect' | undefined {
  const type = isObject(output.schemas) ? output.schemas.type : undefined;
  return type === 'valibot' || type === 'effect' ? type : undefined;
}

async function loadSchemasModuleGenerator(type: 'valibot' | 'effect') {
  if (type === 'valibot') {
    return (await import('@orval/valibot')).generateValibotSchemasModule;
  }
  return (await import('@orval/effect')).generateEffectSchemasModule;
}

async function writeSpecsInternal(
  builder: WriteSpecBuilder,
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
  preformatted = false,
  writtenFiles: ReadonlySet<string> = new Set(),
) {
  const { info, schemas, target } = builder;
  const { output } = options;

  // `getApiBuilder` builds the schema→tag map when `schemas.splitByTags` is on.
  // The extra files rendered there and the writers below share that one map, so
  // all their imports agree. The config stays the source of truth for whether
  // to split, so a builder that arrives without a map still trips the
  // `operationSchemas` guard below rather than silently writing a flat layout.
  const { schemaTagMap, schemaOutputPlan } = builder;
  const shouldSplitSchemasByTags =
    isObject(output.schemas) && output.schemas.splitByTags === true;
  const header = getHeader(output.override.header, info);

  if (output.schemas) {
    const schemasPath = isString(output.schemas)
      ? output.schemas
      : output.schemas.path;

    const isZodSchemas =
      (!isString(output.schemas) && output.schemas.type === 'zod') ||
      // Auto-promote a string `schemas:` to the zod writer when client is zod
      // and the reusable flag is on. We deliberately don't promote when the
      // user explicitly set `{ type: 'typescript' }` — that signals intent
      // to keep TS types, even alongside a zod client.
      (isString(output.schemas) &&
        output.client === 'zod' &&
        output.override.zod.generateReusableSchemas);

    const singleSchemasFile =
      isObject(output.schemas) && output.schemas.mode === 'single';
    if (shouldSplitSchemasByTags && output.operationSchemas) {
      throw new Error(
        'schemas.splitByTags cannot be used with output.operationSchemas. ' +
          'The tags-split schema mode handles operation type placement within tag directories.',
      );
    }

    const schemasModuleType = getSchemasModuleType(output);
    if (schemasModuleType) {
      const generateSchemasModule =
        await loadSchemasModuleGenerator(schemasModuleType);
      const schemasModule = generateSchemasModule(
        {
          spec: builder.spec,
          target: builder.target,
          schemas,
          verbOptions: builder.verbOptions,
        },
        output,
        workspace,
      );
      // Written even when empty: the workspace barrel re-exports it.
      await writeGeneratedFile(
        getSchemasModulePath(schemasPath, output.schemaFileExtension),
        header + (schemasModule || 'export {};\n'),
      );
    } else if (isZodSchemas) {
      const zodWriters = await loadZodWriters();
      // Use the schema-specific extension so the global `fileExtension` (which
      // also drives client/mock outputs) isn't dragged into the zod world.
      const fileExtension = output.schemaFileExtension;

      // Reusable component schemas live as separate files under `schemasPath`,
      // so we resolve the user's `override.zod.params` mutator once relative
      // to that directory and pass it down. Each emitted schema file lives in
      // the same dir, so the relative import is identical across files. In
      // `single` mode the path may name the schema module itself; the mutator
      // then sits beside it.
      const schemasDir =
        singleSchemasFile && namesAFile(schemasPath)
          ? path.dirname(schemasPath)
          : schemasPath;
      const schemasParamsMutator = output.override.zod.params
        ? await generateMutator({
            output: path.join(schemasDir, `__params__${fileExtension}`),
            mutator: output.override.zod.params,
            name: 'zodParams',
            workspace,
            tsconfig: output.tsconfig,
          })
        : undefined;

      if (singleSchemasFile) {
        await zodWriters.writeZodSchemasSingle(
          builder,
          builder.verbOptions,
          schemasPath,
          fileExtension,
          header,
          output,
          { spec: builder.spec, target: builder.target, workspace, output },
          schemasParamsMutator,
        );
      } else if (shouldSplitSchemasByTags) {
        const componentDirs = await zodWriters.writeZodSchemas(
          builder,
          schemasPath,
          fileExtension,
          header,
          output,
          schemasParamsMutator,
          schemaTagMap,
          schemaOutputPlan,
        );

        const verbDirs = await zodWriters.writeZodSchemasFromVerbs(
          builder.verbOptions,
          schemasPath,
          fileExtension,
          header,
          output,
          {
            spec: builder.spec,
            target: builder.target,
            workspace,
            output,
          },
          schemaTagMap,
          schemaOutputPlan,
        );

        if (output.indexFiles) {
          if (schemaOutputPlan) {
            await zodWriters.writeZodSchemaRoutesBarrel(
              schemaOutputPlan,
              fileExtension,
              header,
              [...componentDirs.values(), ...verbDirs.values()].flat(),
              output.namingConvention,
              output.tsconfig,
            );
          } else {
            await zodWriters.writeZodSchemaTagsSplitBarrel(
              schemasPath,
              fileExtension,
              header,
              componentDirs,
              verbDirs,
              output.namingConvention,
              output.tsconfig,
            );
          }
        }
      } else {
        const componentDirs = await zodWriters.writeZodSchemas(
          builder,
          schemasPath,
          fileExtension,
          header,
          output,
          schemasParamsMutator,
          undefined,
          schemaOutputPlan,
        );

        const verbDirs = await zodWriters.writeZodSchemasFromVerbs(
          builder.verbOptions,
          schemasPath,
          fileExtension,
          header,
          output,
          {
            spec: builder.spec,
            target: builder.target,
            workspace,
            output,
          },
          undefined,
          schemaOutputPlan,
        );

        if (schemaOutputPlan && output.indexFiles) {
          await zodWriters.writeZodSchemaRoutesBarrel(
            schemaOutputPlan,
            fileExtension,
            header,
            [...componentDirs.values(), ...verbDirs.values()].flat(),
            output.namingConvention,
            output.tsconfig,
          );
        } else if (output.indexFiles) {
          // Both writers above merge into this barrel, which may already hold
          // another output's exports; checked once both have run.
          await warnAmbiguousBarrelExports(path.join(schemasPath, 'index.ts'));
        }
      }
    } else {
      const fileExtension = output.schemaFileExtension || '.ts';

      if (singleSchemasFile) {
        // Every model in one module, like the `<target>.schemas` file written
        // without `output.schemas`, but at `schemas.path` (#4235).
        const schemasFilePath = namesAFile(schemasPath)
          ? schemasPath
          : path.join(schemasPath, `index${fileExtension}`);
        // Without a target, relative imports are relative to the schemas
        // file itself, not the process working directory.
        const { dirname } = getFileInfo(output.target || schemasFilePath, {
          extension: output.fileExtension,
        });
        await writeGeneratedFile(
          schemasFilePath,
          header +
            generateInlineModelsWithImports(schemas, {
              precedingContent: header,
              rebase: (imports) =>
                rebaseRelativeImportPaths(imports, {
                  dirname,
                  importerPath: schemasFilePath,
                }),
            }),
        );
      } else if (schemaOutputPlan) {
        await writeRoutedSchemas({
          plan: schemaOutputPlan,
          target,
          namingConvention: output.namingConvention,
          fileExtension,
          header,
          indexFiles: output.indexFiles,
          tsconfig: output.tsconfig,
        });
        // Split schemas by tag into subdirectories
      } else if (shouldSplitSchemasByTags) {
        if (!schemaTagMap) {
          throw new Error(
            'schemas.splitByTags is enabled but no schema tag map was built. ' +
              'The map comes from getApiBuilder, so a WriteSpecBuilder assembled ' +
              'another way has to carry one.',
          );
        }
        await writeSchemasTagsSplit({
          schemaPath: schemasPath,
          schemas,
          target,
          namingConvention: output.namingConvention,
          fileExtension,
          header,
          indexFiles: output.indexFiles,
          tsconfig: output.tsconfig,
          factoryOutputDirectory: output.factoryMethods?.outputDirectory,
          schemaTagMap,
        });
      } else if (output.operationSchemas) {
        const { regularSchemas, operationSchemas: opSchemas } =
          splitSchemasByType(schemas);

        // Fix cross-directory imports before writing (both directions)
        const regularSchemaNames = new Set(regularSchemas.map((s) => s.name));
        const operationSchemaNames = new Set(opSchemas.map((s) => s.name));
        fixCrossDirectoryImports(
          opSchemas,
          regularSchemaNames,
          schemasPath,
          output.operationSchemas,
          output.namingConvention,
          fileExtension,
          output.tsconfig,
        );
        fixRegularSchemaImports(
          regularSchemas,
          operationSchemaNames,
          schemasPath,
          output.operationSchemas,
          output.namingConvention,
          fileExtension,
          output.tsconfig,
        );

        // Write regular schemas to schemas path
        if (regularSchemas.length > 0) {
          await writeSchemas({
            schemaPath: schemasPath,
            schemas: regularSchemas,
            target,
            namingConvention: output.namingConvention,
            fileExtension,
            header,
            indexFiles: output.indexFiles,
            tsconfig: output.tsconfig,
            factoryOutputDirectory: output.factoryMethods?.outputDirectory,
          });
        }

        // Write operation schemas to operationSchemas path
        if (opSchemas.length > 0) {
          await writeSchemas({
            schemaPath: output.operationSchemas,
            schemas: opSchemas,
            target,
            namingConvention: output.namingConvention,
            fileExtension,
            header,
            indexFiles: output.indexFiles,
            tsconfig: output.tsconfig,
            factoryOutputDirectory: output.factoryMethods?.outputDirectory,
          });

          // Add re-export from operations in the main schemas index
          if (output.indexFiles) {
            await addOperationSchemasReExport(
              schemasPath,
              output.operationSchemas,
              header,
            );
          }
        }
      } else {
        await writeSchemas({
          schemaPath: schemasPath,
          schemas,
          target,
          namingConvention: output.namingConvention,
          fileExtension,
          header,
          indexFiles: output.indexFiles,
          tsconfig: output.tsconfig,
          factoryOutputDirectory: output.factoryMethods?.outputDirectory,
        });
      }
    }
  }

  // Emit a consolidated faker mock file for `components/schemas` when the
  // faker generator opts in with `schemas: true`. Lives alongside the
  // generated TS schema types so factories can import them directly. Under
  // `contentMapper.mock` the spec serves them.
  const fakerSchemaPath = output.contentMapper?.mock
    ? undefined
    : await writeFakerSchemaMocks(builder, options, header, schemaTagMap);

  let implementationPaths: string[] = [];

  // The client served from the spec is not written, so a target only places
  // the mocks, unless those are served too.
  const servesClient = !!output.contentMapper?.client;
  const writesMocks =
    output.mock.generators.length > 0 && !output.contentMapper?.mock;
  if (output.target && (!servesClient || writesMocks)) {
    const writeMode = servesClient
      ? writeContentMapperMocks
      : getWriteMode(output.mode);
    const hasOperations = Object.keys(builder.operations).length > 0;
    const needZodSchemasInline = shouldGenerateZodSchemasInline(
      output,
      hasOperations,
    );
    // The zod client's `import * as zod from 'zod'` is a *usage-gated* dependency
    // import: it's only emitted when an operation's generated schema actually
    // references the `zod` token. When every operation is a pure-`$ref` alias
    // (e.g. `export const FooResponse = Bar`), the client emits no zod import —
    // so the inline schema block (which always uses zod) must supply it itself.
    // When an operation does use zod the client already imports it, and a second
    // import would redeclare the `zod` binding — so the inline block omits it.
    // This only applies to `single` mode where schemas concatenate into the
    // operation file. In split/tags/tags-split modes the schemas are written to
    // a separate `.schemas.ts` file that never sees the operation's imports, so
    // the zod import must always be emitted there.
    const isSchemasInSeparateFile = output.mode !== OutputMode.SINGLE;
    const operationsUseZod = Object.values(builder.operations).some(
      (operation) => /\bzod\b/.test(operation.implementation),
    );
    const includeZodImport = isSchemasInSeparateFile || !operationsUseZod;

    // Inline component schemas (when `generateReusableSchemas` is on without a
    // dedicated `output.schemas` dir) need their own `paramsMutator` resolved
    // relative to `output.target`. Per-operation mutators in `generateZodRoute`
    // don't cover the shared `export const Pet = …` definitions emitted here,
    // so without this the inlined components would silently skip injection.
    const inlineSchemasParamsMutator =
      needZodSchemasInline && output.override.zod.params
        ? await generateMutator({
            output: output.target,
            mutator: output.override.zod.params,
            name: 'zodParams',
            workspace,
            tsconfig: output.tsconfig,
          })
        : undefined;
    // Every non-`single` mode (`split` / `tags` / `tags-split`) writes inline
    // schemas to a separate `.schemas` file alongside the operation file(s),
    // so they need their own params-mutator import. Only in `single` mode do
    // the schemas concatenate into the operation file and inherit its import
    // (emitted via each verb's `mutators` array in `generateZodRoute`) — re-
    // emitting from inline would produce a duplicate `import` line there.
    // With no operations at all, even in `single` mode the file builder has
    // no operation mutators to lean on, so we still emit.
    const includeParamsImport = !hasOperations || isSchemasInSeparateFile;
    const zodWriters = needZodSchemasInline
      ? await loadZodWriters()
      : undefined;

    // A separate schemas file always imports `valibot`. Inline schemas bring
    // the import only when no operation already uses `v`.
    const needValibotSchemasInline = shouldGenerateValibotSchemasInline(
      output,
      builder.spec,
    );
    const includeValibotImport =
      needValibotSchemasInline &&
      (isSchemasInSeparateFile ||
        !Object.values(builder.operations).some((operation) =>
          getReferencedIdentifiers(operation.implementation).has('v'),
        ));
    const valibotModule = needValibotSchemasInline
      ? await import('@orval/valibot')
      : undefined;

    const effectModule = shouldGenerateEffectSchemasInline(
      output,
      builder.operations,
    )
      ? await import('@orval/effect')
      : undefined;

    implementationPaths = await writeMode({
      builder,
      workspace,
      output,
      projectName,
      header,
      needSchema: shouldGenerateSchemas(output, hasOperations, builder),
      schemaTagMap,
      schemaOutputPlan,
      generateSchemasInline: needZodSchemasInline
        ? (precedingContent, followingContent) =>
            // oxlint-disable-next-line typescript/no-non-null-assertion
            zodWriters!.addFormatTypeImports(
              // oxlint-disable-next-line typescript/no-non-null-assertion
              zodWriters!.generateZodSchemasInline(
                builder,
                output,
                includeZodImport,
                inlineSchemasParamsMutator,
                includeParamsImport,
                undefined,
                undefined,
                `${precedingContent ?? ''}\n${followingContent ?? ''}`,
              ),
              output.override,
              precedingContent,
            )
        : valibotModule
          ? (precedingContent, followingContent) =>
              valibotModule.generateValibotSchemasInline(
                builder,
                output,
                includeValibotImport,
                precedingContent,
                followingContent,
              )
          : effectModule
            ? (precedingContent) =>
                effectModule.generateEffectSchemasInline(
                  builder,
                  output,
                  precedingContent,
                )
            : undefined,
    });
  }

  if (fakerSchemaPath) {
    await reexportFakerSchemaFactories(output, fakerSchemaPath);
  }

  // After the mode writers, which produce the mock factories it lists.
  const operationManifestPath = await writeOperationManifest(
    builder,
    output,
    header,
  );
  const fixturesPath = await writeFixtures(builder, output, header);

  if (output.workspace) {
    const workspacePath = output.workspace;
    const indexFile = path.join(workspacePath, 'index.ts');
    // Skip per-mock-entry output files when emitting the workspace index.
    // The cleanup pass removes any path matching `.<ext>.ts` for every
    // configured generator's extension (`msw`, `faker`, etc.).
    const mockExtensions = output.mock.generators.map((g) =>
      getMockFileExtensionByTypeName(g),
    );
    // Append `getImportExtension` so NodeNext / Node16 module resolution gets
    // the required local-file extension on each barrel re-export. Derive the
    // specifier from the full path so a multi-part `fileExtension` (e.g.
    // `.generated.ts`) is stripped once in full rather than just the trailing
    // `.ts`, which would double the prefix (e.g. `pets.generated.generated`).
    const importExtension = getImportExtension(
      output.fileExtension,
      output.tsconfig,
    );

    const implementationPathsForIndex = getImplementationPathsForIndex(
      output,
      implementationPaths,
      indexFile,
    );

    const imports = implementationPathsForIndex
      .filter(
        (p) =>
          mockExtensions.length === 0 ||
          !mockExtensions.some((ext) => p.endsWith(`.${ext}.ts`)),
      )
      .map((p) => {
        const relative = upath.getRelativeImportPath(indexFile, p, true);
        // The sibling `<target>.schemas` file is named with
        // `schemaFileExtension`, which need not end in `fileExtension`
        // (`.types.ts` next to `.gen.ts`).
        const fileExtension =
          !p.endsWith(output.fileExtension) &&
          p.endsWith(output.schemaFileExtension)
            ? output.schemaFileExtension
            : output.fileExtension;
        return (
          stripFileExtension(relative, fileExtension) +
          getImportExtension(fileExtension, output.tsconfig)
        );
      });

    if (output.schemas) {
      const schemasPath = isString(output.schemas)
        ? output.schemas
        : output.schemas.path;
      const isNamedSingleSchema =
        isObject(output.schemas) &&
        output.schemas.mode === 'single' &&
        namesAFile(schemasPath);
      const isSchemasModule = getSchemasModuleType(output) !== undefined;

      if (schemaOutputPlan) {
        imports.push(
          upath.getRelativeImportPath(indexFile, schemaOutputPlan.basePath),
        );
      } else if (isSchemasModule || isNamedSingleSchema) {
        const schemasModule = isSchemasModule
          ? getSchemasModulePath(schemasPath, output.schemaFileExtension)
          : schemasPath;
        const schemaSourceExtension = path.extname(schemasModule);
        const schemaImportExtension = getImportExtension(
          schemaSourceExtension,
          output.tsconfig,
        );
        const relative = upath.getRelativeImportPath(
          indexFile,
          schemasModule,
          true,
        );
        imports.push(
          stripFileExtension(relative, schemaSourceExtension) +
            schemaImportExtension,
        );
      } else {
        imports.push(
          upath.getRelativeImportPath(
            indexFile,
            getFileInfo(schemasPath).dirname,
          ),
        );
      }
    }

    // With only the models, the spec has no runtime values, so they are
    // re-exported as types. A served client is re-exported as values.
    const typeOnlyExports = new Set<string>();
    if (output.contentMapper?.schemas) {
      const specExport = upath.getRelativeImportPath(
        indexFile,
        output.contentMapper.specPath,
        true,
      );
      imports.push(specExport);
      if (!output.contentMapper.client) typeOnlyExports.add(specExport);
    }

    if (output.operationSchemas) {
      imports.push(
        upath.getRelativeImportPath(
          indexFile,
          getFileInfo(output.operationSchemas).dirname,
        ),
      );
    }

    if (output.indexFiles) {
      // The workspace barrel can share its path with the implementation
      // target (#3675: `target` === `<workspace>/index.ts`), so non-export
      // lines are preserved rather than overwritten. Dedup on the bare
      // specifier (not the formatted line) so a formatter changing quote
      // style between runs can't reintroduce duplicates (#3756). Stale
      // relative exports whose targets no longer exist are pruned so removed
      // operations/projects do not leave dangling imports behind (#3763).
      const generatedExports = [...new Set(imports)];
      const workspaceExports = output.workspaceExports
        ? applyWorkspaceExports(output.workspaceExports, generatedExports)
        : generatedExports;
      const keptExports = new Set(workspaceExports);
      await reconcileWorkspaceBarrel(
        indexFile,
        workspaceExports,
        output.fileExtension,
        importExtension,
        new Set(generatedExports.filter((s) => !keptExports.has(s))),
        typeOnlyExports,
      );

      // Use the full (unfiltered) implementation paths here, not
      // `implementationPathsForIndex` — for tags-operations modes that list
      // is narrowed to just the root barrel + global schemas so the barrel
      // body above doesn't re-export ambiguous duplicate types, but every
      // per-tag/operation/helper/schema/mock file must still reach
      // `afterAllFilesWrite` and the formatter below.
      implementationPaths = [
        indexFile,
        ...excludeFilePath(implementationPaths, indexFile),
      ];
    }
  }

  if (builder.extraFiles.length > 0) {
    await Promise.all(
      builder.extraFiles.map(async (file) =>
        writeGeneratedFile(file.path, file.content),
      ),
    );

    implementationPaths = [
      ...implementationPaths,
      ...builder.extraFiles.map((file) => file.path),
    ];
  }

  const paths = [
    ...(schemaOutputPlan
      ? [
          schemaOutputPlan.basePath,
          ...schemaOutputPlan.routeDirectories,
          ...(schemaOutputPlan.rootIndexPath
            ? [schemaOutputPlan.rootIndexPath]
            : []),
        ]
      : output.schemas
        ? [
            !isString(output.schemas) &&
            output.schemas.mode === 'single' &&
            namesAFile(output.schemas.path)
              ? output.schemas.path
              : getFileInfo(
                  isString(output.schemas)
                    ? output.schemas
                    : output.schemas.path,
                ).dirname,
          ]
        : []),
    ...(fakerSchemaPath ? [fakerSchemaPath] : []),
    ...(operationManifestPath ? [operationManifestPath] : []),
    ...(fixturesPath ? [fixturesPath] : []),
    ...(output.operationSchemas
      ? [getFileInfo(output.operationSchemas).dirname]
      : []),
    ...implementationPaths,
  ];

  if (options.hooks.afterAllFilesWrite) {
    await executeHook(
      'afterAllFilesWrite',
      options.hooks.afterAllFilesWrite,
      paths,
    );
  }

  // Files were already formatted on write by the formatter transform.
  // Taken before the post-pass, which can rewrite files through the writer too.
  const generatedFiles = new Set(writtenFiles);
  if (!preformatted) {
    await runFormatter(output.formatter, paths);
  }
  // A check writes nothing, so it has no factory files on disk to format.
  if (!preformatted && output.formatter && !getGeneratedFileCheck()) {
    const factoryPaths = await getFactoryOutputPaths(
      output,
      generatedFiles,
      paths,
    );
    // Run in batches, apart from the main pass, so a long list of files
    // cannot push the command line over the platform limit.
    for (let i = 0; i < factoryPaths.length; i += FACTORY_FORMAT_BATCH) {
      await runFormatter(
        output.formatter,
        factoryPaths.slice(i, i + FACTORY_FORMAT_BATCH),
      );
    }
  }

  if (output.docs) {
    try {
      let config: Partial<TypeDocOptions> = {};
      let configPath: string | undefined;
      if (isObject(output.docs)) {
        const { configPath: docsConfigPath, ...docsOptions } = output.docs;
        configPath = docsConfigPath;
        // `OutputDocsOptions` is typed structurally so `@orval/core`'s
        // declarations stay free of `typedoc`; the values are TypeDoc's own.
        config = docsOptions as Partial<TypeDocOptions>;
        if (configPath) {
          config.options = configPath;
        }
      }

      const { Application, PackageJsonReader, TSConfigReader, TypeDocReader } =
        await importTypedoc();
      const app = await Application.bootstrapWithPlugins(
        getDocsTypedocOptions(
          paths.map((x) => upath.toUnix(x)),
          config,
        ),
        [
          // Mirrors TypeDoc's own DEFAULT_READERS...
          new TypeDocReader(),
          new PackageJsonReader(),
          new TSConfigReader(),
          // ...plus our own, guaranteeing the markdown plugin survives a
          // user-supplied configPath (see createMarkdownPluginReader).
          createMarkdownPluginReader(),
        ],
      );
      // Set defaults if the have not been provided by the external config.
      if (!app.options.isSet('theme')) {
        app.options.setValue('theme', DOCS_MARKDOWN_THEME);
      }
      if (!app.options.isSet('readme')) {
        app.options.setValue('readme', 'none');
      }
      if (!app.options.isSet('logLevel')) {
        app.options.setValue('logLevel', 'None');
      }
      const project = await app.convert();
      if (project) {
        const outputPath = app.options.getValue('out');
        app.outputs.setDefaultOutputName(
          getDocsOutputName(app.options.getValue('theme')),
        );
        await app.generateOutputs(project);

        await runFormatter(output.formatter, [outputPath]);
      } else {
        throw new Error('TypeDoc not initialized');
      }
    } catch (error) {
      logger.warn(error instanceof Error ? error : 'Unable to generate docs');
    }
  }

  logger.info(
    getGeneratedFileCheck()
      ? `🔍 ${styleText('green', info.title)} - Compared with the existing generated files`
      : createSuccessMessage(info.title),
  );
}

/**
 * The transform that formats each file as it is written, when the formatter
 * can run before the files reach disk. A check formats biome and oxfmt output
 * over stdin too, since it never writes the files those formatters would read.
 */
async function getFormatterTransform(
  options: NormalizedOptions,
): Promise<GeneratedFileTransform | undefined> {
  if (options.hooks.afterAllFilesWrite) {
    return;
  }
  const formatter = options.output.formatter;
  if (formatter === SupportedFormatter.PRETTIER) {
    return createPrettierFileTransform();
  }
  if (
    getGeneratedFileCheck() &&
    (formatter === SupportedFormatter.BIOME ||
      formatter === SupportedFormatter.OXFMT)
  ) {
    return createStdinFormatterTransform(formatter);
  }
  return;
}

export async function writeSpecs(
  builder: WriteSpecBuilder,
  workspace: string,
  options: NormalizedOptions,
  projectName?: string,
): Promise<void> {
  const transform = await getFormatterTransform(options);

  if (transform) {
    return withGeneratedFileTransform(transform, () =>
      writeSpecsInternal(builder, workspace, options, projectName, true),
    );
  }

  // Without a write-time transform, record what the run writes, so the
  // formatter post-pass can reach generated files outside the usual paths.
  if (!options.output.formatter) {
    return writeSpecsInternal(builder, workspace, options, projectName);
  }
  const writtenFiles = new Set<string>();
  const recordWrittenFile: GeneratedFileTransform = (filePath, content) => {
    writtenFiles.add(path.resolve(filePath));
    return Promise.resolve(content);
  };
  return withGeneratedFileTransform(recordWrittenFile, () =>
    writeSpecsInternal(
      builder,
      workspace,
      options,
      projectName,
      false,
      writtenFiles,
    ),
  );
}

const FACTORY_FORMAT_BATCH = 50;

// Factory files outside the other generated paths, when
// `factoryMethods.outputDirectory` points elsewhere. Only what this run wrote
// is formatted, since that directory may also hold the user's own code; the
// directory itself is passed when everything in it came from this run.
async function getFactoryOutputPaths(
  output: NormalizedOutputOptions,
  writtenFiles: ReadonlySet<string>,
  generatedPaths: readonly string[],
): Promise<string[]> {
  if (!output.schemas || !output.factoryMethods) {
    return [];
  }
  const factoryDirectory = path.resolve(output.factoryMethods.outputDirectory);
  const covered = generatedPaths.map((generated) => path.resolve(generated));
  if (covered.some((generated) => isInside(generated, factoryDirectory))) {
    return [];
  }
  const factoryFiles = [...writtenFiles]
    .filter(
      (file) =>
        isInside(factoryDirectory, file) &&
        !covered.some((generated) => isInside(generated, file)),
    )
    .toSorted();
  if (
    factoryFiles.length === 0 ||
    covered.some((generated) => isInside(factoryDirectory, generated))
  ) {
    return factoryFiles;
  }
  try {
    const directory = await fs.promises.opendir(factoryDirectory, {
      recursive: true,
    });
    for await (const entry of directory) {
      if (
        !entry.isDirectory() &&
        !writtenFiles.has(path.join(entry.parentPath, entry.name))
      ) {
        return factoryFiles;
      }
    }
    return [factoryDirectory];
  } catch {
    return factoryFiles;
  }
}

function isInside(directory: string, file: string): boolean {
  const relative = path.relative(directory, file);
  return (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * With `contentMapper.client`, write only the mocks of the `single` mode: the
 * client is served from the spec, so its file is left out.
 */
async function writeContentMapperMocks(
  props: WriteModeProps,
): Promise<string[]> {
  const output: NormalizedOutputOptions = {
    ...props.output,
    mode: OutputMode.SINGLE,
    mock: { ...props.output.mock, inline: false },
    override: {
      ...props.output.override,
      fetch: {
        ...props.output.override.fetch,
        runtimeImplementationStyle: 'inline',
      },
    },
  };
  const targetPath = getFileInfo(output.target, {
    extension: output.fileExtension,
  }).path;
  const mocks = (await generateSingleMode({ ...props, output })).filter(
    (file) => file.path !== targetPath,
  );
  for (const file of mocks) {
    await writeGeneratedFile(file.path, file.content);
  }
  return mocks.map((file) => file.path);
}

function getWriteMode(mode: OutputMode) {
  switch (mode) {
    case OutputMode.SPLIT: {
      return writeSplitMode;
    }
    case OutputMode.TAGS: {
      return writeTagsMode;
    }
    case OutputMode.TAGS_SPLIT: {
      return writeSplitTagsMode;
    }
    case OutputMode.TAGS_OPERATIONS: {
      return writeTagsOperationsMode;
    }
    case OutputMode.TAGS_OPERATIONS_SPLIT: {
      return writeTagsOperationsSplitMode;
    }
    default: {
      return writeSingleMode;
    }
  }
}
