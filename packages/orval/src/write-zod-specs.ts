import path from 'node:path';

import {
  compareNatural,
  isInlineSchema,
  type ContextSpec,
  conventionName,
  DefaultTag,
  encodeJsonPointerSegment,
  escapeRegExp,
  findMediaType,
  generateImports,
  type GeneratorImport,
  type GeneratorMutator,
  getReferencedFormatTypeImports,
  getImportExtension,
  getRefInfo,
  hasSchemaDefinition,
  isBrandablePrimitiveSchema,
  isComponentRef,
  kebab,
  type NamingConvention,
  type NormalizedFormatTypeMap,
  type NormalizedModelTypeChecksOptions,
  type NormalizedOutputOptions,
  type OpenApiParameterObject,
  type OpenApiParameterWithSchemaObject,
  type OpenApiReferenceObject,
  type OpenApiRequestBodyObject,
  type OpenApiSchemaObject,
  pascal,
  resolveRef,
  resolveValue,
  type SchemaExtension,
  type SchemaOutputPlan,
  type Tsconfig,
  upath,
  writeGeneratedFile,
  type ZodCoerceType,
  type ZodVariantOption,
  type ZodVersionOption,
} from '@orval/core';
import {
  assertZodTarget,
  dereference,
  generateFormDataZodSchema,
  generateZodValidationSchemaDefinition,
  getFormatTypeZodImports,
  getZodImportSource,
  mergeRefinementImports,
  parseZodValidationSchemaDefinition,
  renderZodExport,
  resolveIsZodV4,
  supportsZodXor,
  type ZodValidationSchemaDefinition,
} from '@orval/zod';

import {
  createRecursiveInputs,
  type RecursiveInputs,
} from './recursive-input-types';
import {
  generateReusableSchemaSet,
  resolveSchemaName,
  resolveSchemaNames,
  type ReusableSchemaEntry,
  rewriteReusableSchemas,
  rewriteSentinelsToDirect,
} from './reusable-schemas';
import { reconcileZodBarrel } from './utils/barrel';
import { namesAFile } from './utils/options';
import { generateZodModelTypeChecks } from './zod-model-type-checks';

interface ZodSchemaFileEntry {
  schemaName: string;
  consts: string;
  zodExpression: string;
  /** Runtime imports referenced by custom Zod refinements. */
  imports?: GeneratorImport[];
  /** Pre-rendered `import { x } from './x'` lines for reusable-schema refs. */
  importStatements?: string[];
  /** Alias exports for equivalent schemas routed to this canonical file. */
  aliasExports?: string;
}

type ZodSchemaFileToWrite = ZodSchemaFileEntry & {
  filePath: string;
};

// Always a namespace import: `import { z as zod }` pulls in zod's assembled `z` object,
// which transitively references every locale table and cannot be tree-shaken. Matches
// what `@orval/zod` and `@orval/effect` already emit via `namespaceImport`.
const getZodSchemaImportStatement = (variant: ZodVariantOption) =>
  `import * as zod from '${getZodImportSource(variant)}';`;

/** The local bindings already occupied by a generated module. */
const getOccupiedZodBindings = (...contents: string[]): Set<string> => {
  const occupied = new Set(['zod']);
  for (const content of contents) {
    for (const match of content.matchAll(
      /^(?:export\s+)?(?:declare\s+)?(?:const|let|var|type|interface|class|function|enum)\s+([A-Za-z_$][\w$]*)/gm,
    )) {
      if (match[1]) occupied.add(match[1]);
    }
    // Sibling schema and params-mutator imports are emitted one per statement.
    for (const match of content.matchAll(
      /^import\s+(?:type\s+)?(?:\{\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*\}|([\w$]+)|\*\s+as\s+([\w$]+))\s+from\s+/gm,
    )) {
      const localName = [match[2], match[1], match[3], match[4]].find(Boolean);
      if (localName) occupied.add(localName);
    }
  }
  return occupied;
};

/** Merge refinement imports at the generated-module boundary, not per schema. */
const renderRefinementImportStatements = (
  imports: readonly GeneratorImport[],
  generatedContent = '',
  siblingImports = '',
): string => {
  if (imports.length === 0) return '';
  const merged = mergeRefinementImports(imports);
  const occupied = getOccupiedZodBindings(generatedContent, siblingImports);
  const refinementBindings = new Map<string, string>();
  const refinementNames = new Set(merged.map((imp) => imp.alias ?? imp.name));
  for (const imp of merged) {
    const localName = imp.alias ?? imp.name;
    const source = `${imp.importPath}:${imp.name}:${!!imp.namespaceImport}`;
    if (
      occupied.has(localName) ||
      (refinementBindings.has(localName) &&
        refinementBindings.get(localName) !== source)
    ) {
      const baseAlias = `${localName}Refinement`;
      let alias = baseAlias;
      let suffix = 2;
      while (occupied.has(alias) || refinementNames.has(alias)) {
        alias = `${baseAlias}${suffix++}`;
      }
      throw new Error(
        `Refinement import "${imp.name}" from "${imp.importPath}" conflicts on local name "${localName}". Set its import alias to "${alias}" and reference that alias in the refinement callable.`,
      );
    }
    refinementBindings.set(localName, source);
  }
  // Core's generateImports handles named/default imports, but renders namespace
  // imports as named imports. Preserve `import * as name` explicitly here.
  const named = generateImports({
    imports: merged.filter((imp) => !imp.namespaceImport),
  });
  const namespaces = merged
    .filter((imp) => imp.namespaceImport)
    .map(
      (imp) =>
        `import * as ${imp.alias ?? imp.name} from ${JSON.stringify(imp.importPath)};`,
    );
  return [named, ...namespaces].filter(Boolean).join('\n');
};

// The line that stands in for the type check of a skipped schema.
const SKIPPED_CHECK_COMMENT = /^ {2}\/\/ [^\n]*?: skipped, [^\n]*$/gm;

// An import statement. It names modules, not functions, so its path must not
// count as a reference, such as a `models` path next to a function `models`.
const IMPORT_STATEMENT = /^import\b(?:[^;'"]*?\bfrom\s*)?\s*(['"])[^'"\n]*\1/gm;

/**
 * Adds the imports of the `formatType` functions and types Zod schema
 * `content` references below its `zod` import, or above the content when it
 * has none. Schemas inlined into a file skip the imports of
 * `precedingContent`, the part of the file written before them.
 */
export function addFormatTypeImports(
  content: string,
  override: Pick<WriteZodOutputOptions['override'], 'formatType' | 'zod'>,
  precedingContent = '',
): string {
  const importedBindings: {
    localName: string;
    importedName: string;
    importPath: string | undefined;
    typeOnly: boolean;
  }[] = [];
  // The clause is matched word by word, so that a whitespace run splits only
  // one way.
  for (const match of `${precedingContent}\n${content}`.matchAll(
    /^import\s+(type\s+)?([^\s;]+(?:\s+[^\s;]+)*?)\s+from\s+(['"])([^'"]+)\3/gm,
  )) {
    const typeImport = match[1];
    const clause = match[2];
    const importPath = match[4];
    if (!clause || !importPath) continue;
    const defaultBinding = clause.match(/^([\w$]+)(?:\s*,|$)/)?.[1];
    if (defaultBinding) {
      importedBindings.push({
        localName: defaultBinding,
        importedName: 'default',
        importPath,
        typeOnly: !!typeImport,
      });
    }
    const namespaceBinding = clause.match(/\*\s+as\s+([\w$]+)/)?.[1];
    if (namespaceBinding) {
      importedBindings.push({
        localName: namespaceBinding,
        importedName: '*',
        importPath,
        typeOnly: !!typeImport,
      });
    }
    for (const specifier of (clause.match(/\{([^{}]*)\}/)?.[1] ?? '').split(
      ',',
    )) {
      const binding = /^(type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(
        specifier.trim(),
      );
      const importedName = binding?.[2];
      if (!importedName) continue;
      importedBindings.push({
        localName: binding[3] || importedName,
        importedName,
        importPath,
        typeOnly: !!typeImport || !!binding[1],
      });
    }
  }

  const isImported = (imp: GeneratorImport): boolean => {
    const localName = imp.alias ?? imp.name;
    const importedName = imp.namespaceImport
      ? '*'
      : imp.default
        ? 'default'
        : imp.name;
    let found = false;
    for (const existing of importedBindings) {
      if (existing.localName !== localName) continue;
      if (
        existing.importPath !== imp.importPath ||
        existing.importedName !== importedName ||
        (existing.typeOnly && imp.values !== false)
      ) {
        throw new Error(
          `Format-type import "${imp.name}" from "${imp.importPath}" conflicts on local name "${localName}" with import "${existing.importedName}" from "${existing.importPath}". Use a distinct import alias${existing.typeOnly ? ' or change the existing type-only import to a value import' : ''}.`,
        );
      }
      found = true;
    }
    if (!found) {
      importedBindings.push({
        localName,
        importedName,
        importPath: imp.importPath,
        typeOnly: imp.values === false,
      });
    }
    return found;
  };

  // The comments of the model type checks and the import statements name no
  // function.
  const referencing = content
    .replaceAll(SKIPPED_CHECK_COMMENT, '')
    .replaceAll(IMPORT_STATEMENT, '');
  const imports = [
    ...getFormatTypeZodImports(referencing, override),
    // A value import of the same local binding, module, and export also covers
    // a type reference. isImported deduplicates that case below.
    ...getReferencedFormatTypeImports(referencing, override, (config) => [
      config.import,
    ]).map((imp) => ({ ...imp, values: false })),
  ].filter((imp) => !isImported(imp));
  if (imports.length === 0) return content;
  const statements = generateImports({ imports });
  const zodImport = getZodSchemaImportStatement(override.zod.variant);
  return content.includes(zodImport)
    ? content.replace(zodImport, () => `${zodImport}\n${statements}`)
    : `${statements}\n\n${content}`;
}

interface WriteZodOutputOptions {
  namingConvention: NamingConvention;
  indexFiles: boolean;
  packageJson?: NormalizedOutputOptions['packageJson'];
  tsconfig?: Tsconfig;
  override: {
    useNamedParameters?: boolean;
    useBrandedTypes?: boolean;
    formatType?: NormalizedFormatTypeMap;
    modelTypeChecks?: NormalizedModelTypeChecksOptions;
    zod: {
      variant: ZodVariantOption;
      version: ZodVersionOption;
      strict: {
        body: boolean;
      };
      generate: {
        param: boolean;
        query: boolean;
        header: boolean;
        body: boolean;
        response: boolean;
      };
      coerce: {
        body: boolean | ZodCoerceType[];
      };
      generateReusableSchemas?: boolean;
      schemaExtension?: SchemaExtension;
      generateMeta?: boolean;
      exactOptional?: boolean;
    };
  };
}

interface WriteZodSchemasInput {
  spec: ContextSpec['spec'];
  target: string;
  schemas: {
    name: string;
    componentName?: string;
    schema?: OpenApiSchemaObject | OpenApiReferenceObject;
  }[];
}

interface WriteZodVerbResponseType {
  value: string;
  isRef?: boolean;
  originalSchema?: OpenApiSchemaObject;
}

interface WriteZodSchemasFromVerbsEntry {
  operationName: string;
  typeName: string;
  tags?: string[];
  originalOperation: {
    requestBody?: OpenApiRequestBodyObject | OpenApiReferenceObject;
    parameters?: (OpenApiParameterObject | OpenApiReferenceObject)[];
  };
  body?: { contentType: string };
  response: {
    types: {
      success: WriteZodVerbResponseType[];
      errors: WriteZodVerbResponseType[];
    };
  };
  override?: {
    splitByContentType?: boolean;
    zod: {
      generate: WriteZodOutputOptions['override']['zod']['generate'];
      schemaExtension?: SchemaExtension;
    };
  };
}

type WriteZodSchemasFromVerbsInput = Record<
  string,
  WriteZodSchemasFromVerbsEntry
>;

interface WriteZodSchemasFromVerbsContext {
  output: {
    override: {
      useDates?: NormalizedOutputOptions['override']['useDates'];
      zod: Pick<
        NormalizedOutputOptions['override']['zod'],
        'dateTimeOptions' | 'timeOptions'
      >;
    };
  };
  spec: ContextSpec['spec'];
  target: string;
  workspace: string;
}

/**
 * Render the `import { ... } from '...'` line for a resolved
 * `GeneratorMutator`. Mirrors the format produced by
 * `generateMutatorImports` in `@orval/core` but inlined to avoid pulling in
 * its full surface area for a single statement.
 */
function buildMutatorImportStatement(mutator: GeneratorMutator): string {
  const importClause = mutator.default ? mutator.name : `{ ${mutator.name} }`;
  return `import ${importClause} from '${mutator.path}';`;
}

const ROOT_DIR = '.';

type SchemaTagMap = Map<string, string>;

type WrittenSchemaInfo = Map<string, string[]>;

function getSchemaDir(
  schemaTagMap: SchemaTagMap | undefined,
  name: string,
): string {
  return schemaTagMap?.get(name) ?? ROOT_DIR;
}

function computeCrossDirImportPath(
  schemasPath: string,
  fromDir: string,
  toDir: string,
  fileName: string,
  importExt: string,
): string {
  if (fromDir === toDir) {
    return `./${fileName}${importExt}`;
  }
  const fromPath =
    fromDir === ROOT_DIR ? schemasPath : path.join(schemasPath, fromDir);
  const toPath =
    toDir === ROOT_DIR ? schemasPath : path.join(schemasPath, toDir);
  const relDir = upath.relativeSafe(fromPath, toPath);
  return `${upath.joinSafe(relDir, fileName)}${importExt}`;
}

function adjustMutatorPathForDir(mutatorPath: string, tagDir: string): string {
  if (tagDir === ROOT_DIR) return mutatorPath;
  if (mutatorPath.startsWith('./')) {
    return `../${mutatorPath.slice(2)}`;
  }
  if (mutatorPath.startsWith('../')) {
    return `../${mutatorPath}`;
  }
  return mutatorPath;
}

/**
 * Whole-word substring check for a resolved mutator alias inside generated
 * code. Plain `String.includes` would false-positive when the user names the
 * mutator something like `min` against `.min(1)`.
 */
function bodyReferencesMutator(
  body: string,
  mutator: GeneratorMutator,
): boolean {
  return new RegExp(String.raw`\b${mutator.name}\b`).test(body);
}

function generateZodSchemaFileContent(
  header: string,
  schemas: ZodSchemaFileEntry[],
  zodVariant: ZodVariantOption,
  // Omit the zod import when the content is concatenated into a file that already
  // imports zod (e.g. inline single-mode output, where the zod client emits its own).
  includeZodImport = true,
  refinementImportsCollector?: GeneratorImport[],
): string {
  // In single-file mode, collect imports from both component and operation
  // schemas before emitting them once in the shared module header.
  const refinementImports = schemas.flatMap((s) => s.imports ?? []);
  if (refinementImportsCollector) {
    refinementImportsCollector.push(...refinementImports);
  }
  const schemaContent = schemas
    .map(({ schemaName, consts, zodExpression, aliasExports }) => {
      const schemaConsts = consts ? `${consts}\n` : '';

      return (
        schemaConsts +
        renderZodExport({
          name: schemaName,
          expression: zodExpression,
          variant: zodVariant,
          companionTypes: true,
        }) +
        (aliasExports ? `\n\n${aliasExports}` : '')
      );
    })
    .join('\n\n');

  // Group the zod import with any reusable-schema imports (deduped across the
  // usually-single entries written to this file), then separate that block
  // from the schema content with a single blank line.
  const refImports = [
    ...new Set(schemas.flatMap((s) => s.importStatements ?? [])),
  ].toSorted();
  const refinementImportStatements = refinementImportsCollector
    ? ''
    : renderRefinementImportStatements(
        refinementImports,
        schemaContent,
        refImports.join('\n'),
      );
  const importBlock = [
    ...(includeZodImport ? [getZodSchemaImportStatement(zodVariant)] : []),
    ...refImports,
    ...(refinementImportStatements ? [refinementImportStatements] : []),
  ].join('\n');

  const separator = importBlock ? `${importBlock}\n\n` : '';
  return `${header}${separator}${schemaContent}\n`;
}

/**
 * Render a single reusable-schema entry's exports (`const` + companion type
 * aliases), shared by the inline single-file and per-file reusable writers.
 *
 * Acyclic schemas keep the original form, deriving the public type from the
 * schema (`zod.input<typeof X>`). Recursive schemas can't: the `const` reads
 * its own binding inside its initializer, so TypeScript can't infer it and a
 * bare `zod.input<typeof X>` would itself be circular. We instead generate the
 * recursive TS type with orval's own model generator (`resolveValue`, the same
 * path that produces `export type X` in the model output, so names line up via
 * `getRefInfo`) and pin the schema to it: `const X: zod.ZodType<X>`. That
 * annotation breaks the self-inference cycle AND preserves full `z.infer`
 * typing through the recursion (instead of collapsing recursive positions to
 * `unknown`).
 */
/**
 * One sibling import the recursive TS type body needs. `name` is the export
 * name in the sibling file (also the basis for the filename); `alias`, when
 * set, is the local binding in this file — emitted as
 * `import { name as alias } from ...`. The aliasing path is triggered by
 * `generateInterface`'s self-name disambiguation (`<X>Bis`); recursive
 * component bodies don't exercise it today but the writer carries `alias`
 * through so any future producer Just Works.
 */
interface ExtraImport {
  name: string;
  alias?: string;
  /** The schema whose file declares `name`, when it is an input type. */
  owner?: string;
}

interface RenderedReusableSchemaEntry {
  content: string;
  /**
   * Imports this entry needs that are NOT already captured in `entry.usedRefs`.
   * Recursive entries render a TypeScript type body via the model generator;
   * names the type body references (e.g. an `AssetRelationType` used as a
   * `Record<>` key from `propertyNames`) won't appear in `usedRefs` because
   * the zod runtime collapses them (record keys become `zod.string()`). The
   * split-mode writer merges these into its per-file import list so the
   * emitted TS type compiles. Empty for acyclic entries.
   */
  extraImports: ExtraImport[];
}

/**
 * Generates the TypeScript type of a recursive schema with the model generator,
 * along with the sub-models it declares and the siblings it imports.
 */
function resolveRecursiveType(
  schema: OpenApiSchemaObject | OpenApiReferenceObject | undefined,
  name: string,
  context: ContextSpec,
): { typeBody: string; subModelBlock: string; imports: ExtraImport[] } {
  const resolved = schema ? resolveValue({ schema, name, context }) : undefined;
  // A direct self-`$ref` makes `resolveValue` alias the self-import (e.g.
  // `__Node`, see `getAliasedImports`). Self-imports are dropped below, so
  // point those aliases back at the type being declared here.
  let typeBody = resolved ? resolved.value : 'unknown';
  for (const imp of resolved?.imports ?? []) {
    if (imp.name !== name || !imp.alias) continue;
    typeBody = typeBody.replaceAll(
      new RegExp(
        String.raw`(?<![\w$])${escapeRegExp(imp.alias)}(?![\w$])`,
        'g',
      ),
      name,
    );
  }
  // The recursive type body is hand-written from `resolved.value`, which
  // references the implicit sub-models `resolveValue` generates for inline
  // enums and nested objects (e.g. `<Name>Type`, `<Name>Target`,
  // `<Name><NestedProp>`). Those live in `resolved.schemas` and MUST be
  // emitted here or the body references undeclared names (TS2552). The
  // acyclic branch never hits this — it derives its type via
  // `zod.input<typeof X>`, so it never names them.
  // Dedupe by name: `resolveValue` can surface the same sub-model twice
  // (e.g. an allOf/oneOf branch re-resolving a shared inline shape), and two
  // `export type X` for one name is a TS2300 duplicate-identifier error. The
  // model writer dedupes the same way (group-by-name in writers/schemas.ts).
  const seenSubModels = new Set<string>();
  const subModels = (resolved?.schemas ?? []).filter((s) => {
    if (seenSubModels.has(s.name)) return false;
    seenSubModels.add(s.name);
    return true;
  });
  const subModelBlock = subModels.length
    ? `${subModels.map((s) => s.model.trimEnd()).join('\n')}\n\n`
    : '';
  // Sub-models are declared locally above, so they're never imports.
  const localNames = new Set(subModels.map((s) => s.name));
  // Dedupe by local binding name (`alias ?? name`). When `resolveValue`
  // surfaces the same component twice — e.g. once aliased, once not —
  // collapsing on the binding key keeps both the file's import list and the
  // generated TS body internally consistent.
  const seen = new Set<string>();
  const extraImports: ExtraImport[] = [];
  for (const imp of resolved?.imports ?? []) {
    if (!imp.name || imp.name === name || localNames.has(imp.name)) {
      continue;
    }
    const bindingKey = imp.alias ?? imp.name;
    if (seen.has(bindingKey)) continue;
    seen.add(bindingKey);
    extraImports.push({
      name: imp.name,
      ...(imp.alias ? { alias: imp.alias } : {}),
    });
  }

  return { typeBody, subModelBlock, imports: extraImports };
}

function renderReusableSchemaEntry(
  entry: ReusableSchemaEntry,
  context: ContextSpec,
  zodVariant: ZodVariantOption,
  isZodV4: boolean,
  inputs: RecursiveInputs,
): RenderedReusableSchemaEntry {
  const consts = entry.consts ? `${entry.consts}\n\n` : '';
  // Resolve the lookup key through `getRefInfo` (the same util every other
  // ref consumer uses) rather than slicing the prefix off `entry.ref` by
  // hand: it guards the `#/components/schemas/` prefix via `isComponentRef`
  // and decodes JSON Pointer escapes (`~1`→`/`, `~0`→`~`) before indexing
  // `components.schemas`. `originalName` is the decoded final segment, which
  // matches the raw `components.schemas` key.
  const rawName = isComponentRef(entry.ref)
    ? getRefInfo(entry.ref, context).originalName
    : undefined;
  const schema = rawName
    ? context.spec.components?.schemas?.[rawName]
    : undefined;

  if (entry.isRecursive) {
    // The zod generator maps every integer to `zod.int()` regardless of
    // `useBigInt`, so the pinned TS type must also say `number` or
    // `zod.ZodType<X>` rejects the schema (#4390).
    const typeContext: ContextSpec = {
      ...context,
      output: {
        ...context.output,
        override: { ...context.output.override, useBigInt: false },
      },
    };
    const { typeBody, subModelBlock, imports } = resolveRecursiveType(
      schema,
      entry.name,
      typeContext,
    );
    const input = inputs.byName.get(entry.name);
    const inputType =
      input && resolveRecursiveType(input.schema, input.name, inputs.context);
    return {
      content:
        consts +
        subModelBlock +
        (inputType?.subModelBlock ?? '') +
        renderZodExport({
          name: entry.name,
          expression: entry.zod,
          variant: zodVariant,
          recursivePin: {
            tsBody: typeBody,
            needsAssertion: entry.needsAssertion,
            ...(input && inputType
              ? {
                  input: {
                    name: input.name,
                    tsBody: input.isOptional
                      ? `${inputType.typeBody} | undefined`
                      : inputType.typeBody,
                    isZodV4,
                  },
                }
              : {}),
          },
        }),
      extraImports: [
        ...imports,
        ...(inputType?.imports ?? []).map((imp) => {
          const owner = inputs.ownerOf.get(imp.name);
          return owner ? { ...imp, owner } : imp;
        }),
      ],
    };
  }

  return {
    content:
      consts +
      renderZodExport({
        name: entry.name,
        // The trailing `;` is folded into the expression (rather than left
        // for the emitter to add) to preserve this call site's pre-existing
        // output byte-for-byte; the schema-file entry above passes its
        // expression bare and emits none. See the module-drift note on
        // `renderReusableSchemaEntry`. The brand goes before that `;`.
        expression: `${entry.zod};`,
        variant: zodVariant,
        companionTypes: true,
      }),
    extraImports: [],
  };
}

const isValidSchemaIdentifier = (name: string) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);

/**
 * Build the sibling-file `import { … } from './…'` block for one reusable
 * schema file. Two sources feed in:
 *   - `usedRefs` — names from the zod runtime expression. Sourced from the
 *     sentinel parser, so always unaliased.
 *   - `extraImports` — names the recursive TS body needs that the zod runtime
 *     collapsed (`propertyNames` $refs, etc.). May carry `alias`.
 * Keyed by export name (`name`) so an aliased `extraImports` entry overrides
 * a bare `usedRefs` entry — the recursive TS body uses the local binding, so
 * the aliased form has to win for the file to compile. Self-refs and
 * non-component identifiers are filtered out.
 *
 * Exported for unit-test coverage of the alias-propagation path; no
 * `resolveValue` producer surfaces aliases here today, so the integration
 * tests can't exercise it.
 */
export function buildSiblingImports({
  usedRefs,
  extraImports,
  entryName,
  componentNames,
  namingConvention,
  importExt,
  schemaTagMap,
  schemaOutputPlan,
  currentDir,
  schemasPath,
}: {
  usedRefs: Iterable<string>;
  extraImports: readonly ExtraImport[];
  entryName: string;
  componentNames: ReadonlySet<string>;
  namingConvention: NamingConvention;
  importExt: string;
  schemaTagMap?: SchemaTagMap;
  schemaOutputPlan?: SchemaOutputPlan;
  currentDir?: string;
  schemasPath?: string;
}): string {
  const importsByName = new Map<string, ExtraImport>();
  // A reference to an equivalent alias of this entry resolves in the same
  // file, so it must not become a self-import.
  const resolvesInSameFile = (name: string) =>
    name === entryName ||
    (schemaOutputPlan !== undefined &&
      schemaOutputPlan.canonicalNameFor(name) ===
        schemaOutputPlan.canonicalNameFor(entryName));
  for (const name of usedRefs) {
    if (resolvesInSameFile(name)) continue;
    importsByName.set(name, { name });
  }
  for (const imp of extraImports) {
    const owner = imp.owner ?? imp.name;
    if (resolvesInSameFile(owner) || !componentNames.has(owner)) {
      continue;
    }
    importsByName.set(imp.name, imp);
  }
  return [...importsByName.values()]
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(({ name, alias, owner = name }) => {
      const importedFile = conventionName(owner, namingConvention);
      const spec = alias ? `${name} as ${alias}` : name;
      const importPath = schemaOutputPlan
        ? schemaOutputPlan.importPathFor(entryName, owner)
        : schemaTagMap && currentDir && schemasPath
          ? computeCrossDirImportPath(
              schemasPath,
              currentDir,
              getSchemaDir(schemaTagMap, owner),
              importedFile,
              importExt,
            )
          : `./${importedFile}${importExt}`;
      // Unlike a schema, an input type has no value under the same name.
      const keyword = owner === name ? 'import' : 'import type';
      return `${keyword} { ${spec} } from '${importPath}';`;
    })
    .join('\n');
}

const isPrimitiveSchemaName = (name: string) =>
  ['string', 'number', 'boolean', 'void', 'unknown', 'never', 'Blob'].includes(
    name,
  );

const dedupeSchemasByName = <T extends { name: string }>(schemas: T[]) => {
  const uniqueSchemas = new Map<string, T>();

  for (const schema of schemas) {
    if (!uniqueSchemas.has(schema.name)) {
      uniqueSchemas.set(schema.name, schema);
    }
  }

  return [...uniqueSchemas.values()];
};

const groupSchemasByFilePath = <T extends { filePath: string }>(
  schemas: T[],
) => {
  const grouped = new Map<string, T[]>();

  for (const schema of schemas) {
    const key = schema.filePath.toLowerCase();
    const existingGroup = grouped.get(key);

    if (existingGroup) {
      existingGroup.push(schema);
    } else {
      grouped.set(key, [schema]);
    }
  }

  const sortedGroups = [...grouped.values()].map((group) =>
    [...group].toSorted((a, b) => compareNatural(a.filePath, b.filePath)),
  );

  return sortedGroups.toSorted((a, b) =>
    compareNatural(a[0].filePath, b[0].filePath),
  );
};

/**
 * Equivalent schemas are aliases of one canonical schema in the plan, and
 * imports of an alias resolve to the canonical file. The alias must be
 * exported from that file instead of written to a separate file that
 * imports never reach.
 */
function getAliasesByCanonical(
  plan: SchemaOutputPlan | undefined,
  writtenNames: ReadonlySet<string>,
): Map<string, string[]> {
  const aliasesByCanonical = new Map<string, string[]>();
  if (!plan) return aliasesByCanonical;
  for (const [alias, canonical] of plan.canonicalNameByAlias) {
    if (alias === canonical || !writtenNames.has(canonical)) continue;
    const aliases = aliasesByCanonical.get(canonical) ?? [];
    aliases.push(alias);
    aliasesByCanonical.set(canonical, aliases);
  }
  return aliasesByCanonical;
}

/** Alias const and companion types pointing at the canonical schema. */
function renderAliasExports(
  canonical: string,
  aliases: readonly string[],
): string {
  return aliases
    .map(
      (alias) =>
        `export const ${alias} = ${canonical};\n` +
        `export type ${alias} = ${canonical};\n` +
        `export type ${alias}Output = ${canonical}Output;`,
    )
    .join('\n\n');
}

/** Resolves a Zod schema file path from the route plan or legacy layout. */
function getZodSchemaFilePath(
  name: string,
  schemasPath: string,
  fileExtension: string,
  namingConvention: NamingConvention,
  schemaOutputPlan?: SchemaOutputPlan,
  schemaTagMap?: SchemaTagMap,
  scopeTag?: string,
): string {
  if (schemaOutputPlan) {
    const existing = schemaOutputPlan.filePathByName.get(name);
    if (existing) return existing;

    // Operation schemas use the default route.
    const tag = scopeTag ?? schemaTagMap?.get(name);
    const scopePath = tag
      ? path.join(
          schemaOutputPlan.routePathByKey.default,
          tag === '.' ? 'shared' : tag,
        )
      : schemaOutputPlan.routePathByKey.default;
    return schemaOutputPlan.registerSchema(name, 'default', scopePath);
  }

  return path.join(
    schemasPath,
    `${conventionName(name, namingConvention)}${fileExtension}`,
  );
}

async function writeZodSchemaIndex(
  schemasPath: string,
  fileExtension: string,
  header: string,
  schemaNames: string[],
  namingConvention: NamingConvention,
  shouldMergeExisting = false,
  tsconfig?: Tsconfig,
  allocatedBaseNameByName?: ReadonlyMap<string, string>,
) {
  const importFileExtension = getImportExtension(fileExtension, tsconfig);
  const indexPath = path.join(schemasPath, `index.ts`);

  const newSpecifiers = [
    ...new Set(
      schemaNames.map((schemaName) => {
        const fileName =
          allocatedBaseNameByName?.get(schemaName) ??
          conventionName(schemaName, namingConvention);
        return `./${fileName}${importFileExtension}`;
      }),
    ),
  ];

  // Dedup on the bare specifier (not the formatted line) so a formatter run
  // between generations can't reintroduce duplicates via quote-style changes
  // (#3756).
  await reconcileZodBarrel(
    indexPath,
    newSpecifiers,
    header,
    shouldMergeExisting,
  );
}

/** Writes a generated Zod barrel without merging unrelated existing exports. */
async function writeZodBarrel(
  indexPath: string,
  specifiers: string[],
  header: string,
) {
  await reconcileZodBarrel(indexPath, specifiers, header, false);
}

/** Writes Zod schema barrels for each route, tag scope, and the root output. */
export async function writeZodSchemaRoutesBarrel(
  plan: SchemaOutputPlan,
  fileExtension: string,
  header: string,
  schemaNames: string[],
  namingConvention: NamingConvention,
  tsconfig?: Tsconfig,
) {
  const namesByScope = new Map<string, string[]>();
  for (const name of schemaNames) {
    const scope =
      plan.scopePathByName.get(name) ?? plan.routePathByName.get(name);
    if (!scope) continue;
    const names = namesByScope.get(scope) ?? [];
    names.push(name);
    namesByScope.set(scope, names);
  }

  const indexImportExt = getImportExtension('.ts', tsconfig);
  // The plan falls back to .ts for an empty configured extension, so the
  // barrel must trim that same effective extension from allocated names.
  const effectiveFileExtension = fileExtension || '.ts';
  // Colliding names get disambiguated files from the plan, so barrels must
  // use the allocated basenames instead of re-deriving them by convention.
  const allocatedBaseNameByName = new Map(
    [...plan.filePathByName].map(([name, filePath]) => [
      name,
      path.basename(filePath).endsWith(effectiveFileExtension)
        ? path.basename(filePath).slice(0, -effectiveFileExtension.length)
        : path.basename(filePath),
    ]),
  );
  for (const [scopePath, names] of namesByScope) {
    await writeZodSchemaIndex(
      scopePath,
      effectiveFileExtension,
      header,
      names,
      namingConvention,
      false,
      tsconfig,
      allocatedBaseNameByName,
    );
  }

  const scopesByRoute = new Map<'default' | 'enum', string[]>();
  for (const [scopePath, names] of namesByScope) {
    const route = plan.routeKeyByName.get(names[0]) ?? 'default';
    const scopes = scopesByRoute.get(route) ?? [];
    scopes.push(scopePath);
    scopesByRoute.set(route, scopes);
  }

  const routeExports: string[] = [];
  for (const route of ['default', 'enum'] as const) {
    const routePath = plan.routePathByKey[route];
    const scopes = scopesByRoute.get(route) ?? [];
    if (scopes.length === 0) continue;

    if (plan.usesTagRouting) {
      const scopeExports = scopes
        .map((scopePath) => {
          const relative = upath.toUnix(path.relative(routePath, scopePath));
          return `./${relative}/index${indexImportExt}`;
        })
        .toSorted((a, b) => compareNatural(a, b));
      await writeZodBarrel(
        path.join(routePath, 'index.ts'),
        scopeExports,
        header,
      );
    }

    const routeName = upath.toUnix(path.relative(plan.basePath, routePath));
    routeExports.push(`./${routeName}/index${indexImportExt}`);
  }

  await writeZodBarrel(
    path.join(plan.basePath, 'index.ts'),
    routeExports,
    header,
  );
}

export async function writeZodSchemaTagsSplitBarrel(
  schemasPath: string,
  fileExtension: string,
  header: string,
  componentDirs: WrittenSchemaInfo,
  verbDirs: WrittenSchemaInfo,
  namingConvention: NamingConvention,
  tsconfig?: Tsconfig,
) {
  const importExt = getImportExtension(fileExtension, tsconfig);
  const indexImportExt = getImportExtension('.ts', tsconfig);

  const allDirs = new Map<string, string[]>();
  for (const [dir, names] of componentDirs) {
    allDirs.set(dir, [...names]);
  }
  for (const [dir, names] of verbDirs) {
    if (allDirs.has(dir)) {
      // oxlint-disable-next-line typescript/no-non-null-assertion
      allDirs.get(dir)!.push(...names);
    } else {
      allDirs.set(dir, [...names]);
    }
  }

  for (const [dir, schemaNames] of allDirs) {
    if (dir === ROOT_DIR) continue;
    const dirPath = path.join(schemasPath, dir);
    await writeZodSchemaIndex(
      dirPath,
      fileExtension,
      header,
      schemaNames,
      namingConvention,
      false,
      tsconfig,
    );
  }

  const rootSchemas = allDirs.get(ROOT_DIR) ?? [];
  const rootExports = [...new Set(rootSchemas)]
    .map((name) => {
      const fileName = conventionName(name, namingConvention);
      return `export * from './${fileName}${importExt}';`;
    })
    .toSorted();

  const tagDirs = [...allDirs.keys()]
    .filter((dir) => dir !== ROOT_DIR)
    .toSorted((a, b) => compareNatural(a, b));

  const tagExports = tagDirs.map((dir) => {
    const dirPath = indexImportExt
      ? `./${dir}/index${indexImportExt}`
      : `./${dir}`;
    return `export * from '${dirPath}';`;
  });

  const allExports = [...rootExports, ...tagExports];
  const rootIndexPath = path.join(schemasPath, 'index.ts');
  const content = `${header}\n${allExports.join('\n')}\n`;
  await writeGeneratedFile(rootIndexPath, content);
}

export function generateZodSchemasInline(
  builder: WriteZodSchemasInput,
  output: WriteZodOutputOptions,
  includeZodImport = true,
  paramsMutator?: GeneratorMutator,
  includeParamsImport = false,
  sharedConstNameRegistry?: Record<string, number>,
  refinementImportsCollector?: GeneratorImport[],
  moduleContent = '',
): string {
  const useReusableSchemas =
    output.override.zod.generateReusableSchemas === true;

  if (useReusableSchemas) {
    return generateZodSchemasInlineReusable(
      builder,
      output,
      includeZodImport,
      paramsMutator,
      includeParamsImport,
      sharedConstNameRegistry,
      refinementImportsCollector,
      moduleContent,
    );
  }

  const schemasWithOpenApiDef = builder.schemas.filter(hasSchemaDefinition);

  if (schemasWithOpenApiDef.length === 0) {
    return '';
  }

  const isZodV4 = resolveIsZodV4(
    output.override.zod.version,
    output.packageJson,
  );
  const hasZodXor = supportsZodXor(output.packageJson);
  assertZodTarget({ variant: output.override.zod.variant, isZodV4 });
  const strict = output.override.zod.strict.body;
  const coerce = output.override.zod.coerce.body;
  const schemas: ZodSchemaFileEntry[] = [];
  // Shared across schemas: an inlined `$ref` can derive the same const name as
  // another schema's own property (e.g. `NetIface.cfg.mtu` vs `NetIfaceCfg.mtu`).
  const constNameRegistry = sharedConstNameRegistry ?? {};

  for (const { name, schema: schemaObject } of schemasWithOpenApiDef) {
    const context: ContextSpec = {
      spec: builder.spec,
      target: builder.target,
      workspace: '',
      output: output as ContextSpec['output'],
    };

    const schemaPath = name;
    const dereferencedSchema = dereference(schemaObject, context, schemaPath);

    const zodDefinition = generateZodValidationSchemaDefinition(
      dereferencedSchema,
      context,
      name,
      strict,
      isZodV4,
      {
        required: true,
        path: schemaPath,
        emitMeta: output.override.zod.generateMeta,
        schemaExtension: output.override.zod.schemaExtension,
        constNameRegistry,
      },
    );

    const parsedZodDefinition = parseZodValidationSchemaDefinition(
      zodDefinition,
      context,
      coerce,
      strict,
      isZodV4,
      undefined,
      undefined,
      output.override.zod.variant,
      output.override.zod.exactOptional,
      hasZodXor,
      output.override.useBrandedTypes &&
        isBrandablePrimitiveSchema(schemaObject)
        ? name
        : undefined,
    );

    schemas.push({
      schemaName: name,
      consts: parsedZodDefinition.consts,
      zodExpression: parsedZodDefinition.zod,
      imports: parsedZodDefinition.imports,
    });
  }

  if (schemas.length === 0) {
    return '';
  }

  return generateZodSchemaFileContent(
    '',
    schemas,
    output.override.zod.variant,
    includeZodImport,
    refinementImportsCollector,
  );
}

// Schema roots use raw component keys: a sanitized model name may not exist
// in the spec. Responses and request bodies instead get their schema from
// generateComponentDefinition, which combines their media types.
function getReusableSchemaRoots(
  { spec, schemas }: WriteZodSchemasInput,
  context: ContextSpec,
) {
  const refs = Object.keys(spec.components?.schemas ?? {}).map(
    (name) => `#/components/schemas/${encodeJsonPointerSegment(name)}`,
  );
  const contentSchemas = new Map<string, OpenApiSchemaObject>();
  if (spec.components?.responses || spec.components?.requestBodies) {
    const byName = new Map(
      schemas
        .filter(({ componentName }) => componentName === undefined)
        .map(({ name, schema }) => [name, schema]),
    );
    for (const section of ['responses', 'requestBodies'] as const) {
      const components = spec.components[section];
      if (!components) continue;
      for (const key of Object.keys(components)) {
        const ref = `#/components/${section}/${encodeJsonPointerSegment(key)}`;
        const name = resolveSchemaName(ref, context);
        const schema = byName.get(name);
        if (schema === undefined) continue;
        refs.push(ref);
        contentSchemas.set(ref, schema);
      }
    }
  }
  resolveSchemaNames(refs, context);
  return { refs, contentSchemas };
}

function generateZodSchemasInlineReusable(
  builder: WriteZodSchemasInput,
  output: WriteZodOutputOptions,
  includeZodImport = true,
  paramsMutator?: GeneratorMutator,
  includeParamsImport = false,
  constNameRegistry?: Record<string, number>,
  refinementImportsCollector?: GeneratorImport[],
  moduleContent = '',
): string {
  const isZodV4 = resolveIsZodV4(
    output.override.zod.version,
    output.packageJson,
  );
  const hasZodXor = supportsZodXor(output.packageJson);
  assertZodTarget({ variant: output.override.zod.variant, isZodV4 });
  const strict = output.override.zod.strict.body;
  const coerce = output.override.zod.coerce.body;
  const context: ContextSpec = {
    spec: builder.spec,
    target: builder.target,
    workspace: '',
    output: output as ContextSpec['output'],
  };

  const { refs, contentSchemas } = getReusableSchemaRoots(builder, context);
  if (refs.length === 0) return '';

  const entries = generateReusableSchemaSet(refs, context, {
    contentSchemas,
    strict,
    isZodV4,
    coerce,
    variant: output.override.zod.variant,
    generateMeta: output.override.zod.generateMeta,
    exactOptional: output.override.zod.exactOptional,
    hasZodXor,
    schemaExtension: output.override.zod.schemaExtension,
    paramsMutator,
    constNameRegistry,
  });

  const rewritten = rewriteReusableSchemas(entries);
  const inputs = createRecursiveInputs(rewritten, context, {
    isZodV4,
    strict,
    coerce,
    exactOptional: output.override.zod.exactOptional,
  });
  const refinementImports = rewritten.flatMap((entry) => entry.imports ?? []);
  if (refinementImportsCollector) {
    refinementImportsCollector.push(...refinementImports);
  }
  // Single-file inline mode emits every component schema in one file, so
  // recursive entries' TS-type references resolve in-file with no extra
  // imports — discard `extraImports` here.
  const components = rewritten
    .map(
      (entry) =>
        renderReusableSchemaEntry(
          entry,
          context,
          output.override.zod.variant,
          isZodV4,
          inputs,
        ).content,
    )
    .join('\n\n');
  // In split modes (`split` / `tags-split`) the inline schemas are written to
  // a separate `.schemas` file with no other imports, so the params-mutator
  // import has to be emitted here. In `single` / `tags` modes the schemas are
  // concatenated into the operation file, which already imports the same
  // mutator via its per-verb mutators array (see `generateZodRoute`) — we
  // skip emitting it again to avoid a duplicate import line.
  const paramsImport =
    paramsMutator &&
    includeParamsImport &&
    bodyReferencesMutator(components, paramsMutator)
      ? `${buildMutatorImportStatement(paramsMutator)}\n`
      : '';
  const { importLine: modelsImport, block: modelTypeChecks } =
    generateZodModelTypeChecks(context, rewritten, components, {
      moduleContent,
      isZodV4,
      importedNames: paramsImport && paramsMutator ? [paramsMutator.name] : [],
      refinementImports: [
        ...refinementImports,
        ...(refinementImportsCollector ?? []),
      ],
    });
  const body = modelTypeChecks
    ? `${components}\n\n${modelTypeChecks}`
    : components;

  // Omit the zod import when concatenated into a file that already imports it
  // (inline single-mode output where the zod client emits `import * as zod`).
  const zodImport = includeZodImport
    ? `${getZodSchemaImportStatement(output.override.zod.variant)}\n`
    : '';
  const refinementImportStatements = refinementImportsCollector
    ? ''
    : renderRefinementImportStatements(refinementImports, body, paramsImport);
  const importBlock = [
    ...(zodImport ? [zodImport.trimEnd()] : []),
    ...(paramsImport ? [paramsImport.trimEnd()] : []),
    ...(refinementImportStatements ? [refinementImportStatements] : []),
    ...(modelsImport ? [modelsImport] : []),
  ].join('\n');
  const prefix = importBlock ? `${importBlock}\n\n` : '';
  return `${prefix}${body}\n`;
}

/** Writes reusable or inline Zod component schemas using the selected layout. */
export async function writeZodSchemas(
  builder: WriteZodSchemasInput,
  schemasPath: string,
  fileExtension: string,
  header: string,
  output: WriteZodOutputOptions,
  paramsMutator?: GeneratorMutator,
  schemaTagMap?: SchemaTagMap,
  schemaOutputPlan?: SchemaOutputPlan,
): Promise<WrittenSchemaInfo> {
  const useReusableSchemas = output.override.zod.generateReusableSchemas;

  if (useReusableSchemas) {
    return writeZodSchemasReusable(
      builder,
      schemasPath,
      fileExtension,
      header,
      output,
      paramsMutator,
      schemaTagMap,
      schemaOutputPlan,
    );
  }

  const isSplit = !!schemaTagMap;
  const schemasWithOpenApiDef = builder.schemas.filter(hasSchemaDefinition);
  const schemasToWrite: ZodSchemaFileToWrite[] = [];
  const isZodV4 = resolveIsZodV4(
    output.override.zod.version,
    output.packageJson,
  );
  const hasZodXor = supportsZodXor(output.packageJson);
  assertZodTarget({ variant: output.override.zod.variant, isZodV4 });
  const strict = output.override.zod.strict.body;
  const coerce = output.override.zod.coerce.body;
  // Shared across schemas so consts stay unique within the barrel that
  // re-exports every file (e.g. `NetIface.cfg.mtu` vs `NetIfaceCfg.mtu`).
  const constNameRegistry: Record<string, number> = {};
  const aliasesByCanonical = getAliasesByCanonical(
    schemaOutputPlan,
    new Set(schemasWithOpenApiDef.map((schema) => schema.name)),
  );
  const aliasNames = new Set([...aliasesByCanonical.values()].flat());

  for (const generatorSchema of schemasWithOpenApiDef) {
    const { name, schema: schemaObject } = generatorSchema;
    if (aliasNames.has(name)) continue;

    const fileName = conventionName(name, output.namingConvention);
    const tagDir = getSchemaDir(schemaTagMap, name);
    const filePath = schemaOutputPlan
      ? getZodSchemaFilePath(
          name,
          schemasPath,
          fileExtension,
          output.namingConvention,
          schemaOutputPlan,
          schemaTagMap,
        )
      : isSplit
        ? path.join(schemasPath, tagDir, `${fileName}${fileExtension}`)
        : path.join(schemasPath, `${fileName}${fileExtension}`);
    const context: ContextSpec = {
      spec: builder.spec,
      target: builder.target,
      workspace: '',
      output: output as ContextSpec['output'],
    };

    // Dereference the schema to resolve $ref
    const schemaPath = name;
    const dereferencedSchema = dereference(schemaObject, context, schemaPath);

    const zodDefinition = generateZodValidationSchemaDefinition(
      dereferencedSchema,
      context,
      name,
      strict,
      isZodV4,
      {
        required: true,
        path: schemaPath,
        emitMeta: output.override.zod.generateMeta,
        schemaExtension: output.override.zod.schemaExtension,
        constNameRegistry,
      },
    );

    const parsedZodDefinition = parseZodValidationSchemaDefinition(
      zodDefinition,
      context,
      coerce,
      strict,
      isZodV4,
      undefined,
      undefined,
      output.override.zod.variant,
      output.override.zod.exactOptional,
      hasZodXor,
      output.override.useBrandedTypes &&
        isBrandablePrimitiveSchema(schemaObject)
        ? name
        : undefined,
    );

    schemasToWrite.push({
      schemaName: name,
      filePath,
      consts: parsedZodDefinition.consts,
      zodExpression: parsedZodDefinition.zod,
      imports: parsedZodDefinition.imports,
      aliasExports: renderAliasExports(
        name,
        aliasesByCanonical.get(name) ?? [],
      ),
    });
  }

  const groupedSchemasToWrite = groupSchemasByFilePath(schemasToWrite);

  for (const schemaGroup of groupedSchemasToWrite) {
    const fileContent = generateZodSchemaFileContent(
      header,
      schemaGroup,
      output.override.zod.variant,
    );

    await writeGeneratedFile(
      schemaGroup[0].filePath,
      addFormatTypeImports(fileContent, output.override),
    );
  }

  const writtenSchemaNames = groupedSchemasToWrite.map(
    (schemaGroup) => schemaGroup[0].schemaName,
  );

  if (output.indexFiles && !isSplit && !schemaOutputPlan) {
    await writeZodSchemaIndex(
      schemasPath,
      fileExtension,
      header,
      writtenSchemaNames,
      output.namingConvention,
      false,
      output.tsconfig,
    );
  }

  if (isSplit) {
    const dirSchemas: WrittenSchemaInfo = new Map();
    for (const name of writtenSchemaNames) {
      const dir = getSchemaDir(schemaTagMap, name);
      if (!dirSchemas.has(dir)) dirSchemas.set(dir, []);
      // oxlint-disable-next-line typescript/no-non-null-assertion
      dirSchemas.get(dir)!.push(name);
    }
    return dirSchemas;
  }

  return new Map([[ROOT_DIR, writtenSchemaNames]]);
}

/** Writes reusable Zod schemas while preserving their planned route scopes. */
async function writeZodSchemasReusable(
  builder: WriteZodSchemasInput,
  schemasPath: string,
  fileExtension: string,
  header: string,
  output: WriteZodOutputOptions,
  paramsMutator?: GeneratorMutator,
  schemaTagMap?: SchemaTagMap,
  schemaOutputPlan?: SchemaOutputPlan,
): Promise<WrittenSchemaInfo> {
  const isSplit = !!schemaTagMap;
  const isZodV4 = resolveIsZodV4(
    output.override.zod.version,
    output.packageJson,
  );
  const hasZodXor = supportsZodXor(output.packageJson);
  assertZodTarget({ variant: output.override.zod.variant, isZodV4 });
  const strict = output.override.zod.strict.body;
  const coerce = output.override.zod.coerce.body;
  const context: ContextSpec = {
    spec: builder.spec,
    target: builder.target,
    workspace: '',
    output: output as ContextSpec['output'],
  };

  const { refs, contentSchemas } = getReusableSchemaRoots(builder, context);
  const entries = generateReusableSchemaSet(refs, context, {
    contentSchemas,
    strict,
    isZodV4,
    coerce,
    variant: output.override.zod.variant,
    generateMeta: output.override.zod.generateMeta,
    exactOptional: output.override.zod.exactOptional,
    hasZodXor,
    schemaExtension: output.override.zod.schemaExtension,
    paramsMutator,
  });

  const rewritten = rewriteReusableSchemas(
    entries,
    schemaOutputPlan?.canonicalNameByAlias,
  );
  const inputs = createRecursiveInputs(rewritten, context, {
    isZodV4,
    strict,
    coerce,
    exactOptional: output.override.zod.exactOptional,
    canonicalNameByAlias: schemaOutputPlan?.canonicalNameByAlias,
  });

  // Render bodies first so each entry's `extraImports` (names referenced only
  // by the recursive TS type body, e.g. an `AssetRelationType` used as a
  // `Record<>` key the zod runtime collapses to `zod.string()`) can be merged
  // into the per-file import list before assembling the file content.
  const componentNames = new Set(entries.map(({ name }) => name));

  // When `override.zod.params` is set, each component schema may reference
  // the user-provided mutator (e.g. `zodParams`). In non-split mode every
  // reusable schema file lives in the same directory, so the relative path is
  // identical across files. In split mode the import path is computed per
  // entry based on its tag subdirectory.

  const aliasesByCanonical = getAliasesByCanonical(
    schemaOutputPlan,
    new Set(rewritten.map((entry) => entry.name)),
  );
  const aliasNames = new Set([...aliasesByCanonical.values()].flat());
  const entriesToWrite = rewritten.filter(
    (entry) => !aliasNames.has(entry.name),
  );

  for (const entry of entriesToWrite) {
    const tagDir = getSchemaDir(schemaTagMap, entry.name);
    const fileName = conventionName(entry.name, output.namingConvention);
    const filePath = schemaOutputPlan
      ? getZodSchemaFilePath(
          entry.name,
          schemasPath,
          fileExtension,
          output.namingConvention,
          schemaOutputPlan,
          isSplit ? schemaTagMap : undefined,
          isSplit ? tagDir : undefined,
        )
      : isSplit
        ? path.join(schemasPath, tagDir, `${fileName}${fileExtension}`)
        : path.join(schemasPath, `${fileName}${fileExtension}`);
    const importExt = getImportExtension(fileExtension, output.tsconfig);
    const rendered = renderReusableSchemaEntry(
      entry,
      context,
      output.override.zod.variant,
      isZodV4,
      inputs,
    );
    const refImports = buildSiblingImports({
      usedRefs: entry.usedRefs,
      extraImports: rendered.extraImports,
      entryName: entry.name,
      componentNames,
      namingConvention: output.namingConvention,
      importExt,
      schemaOutputPlan,
      ...(isSplit ? { schemaTagMap, currentDir: tagDir, schemasPath } : {}),
    });
    // Only emit the params mutator import on files that actually reference it
    // (schemas with no leaf validators — e.g. a pure `$ref` wrapper — won't).
    const needsParamsImport =
      !!paramsMutator && bodyReferencesMutator(entry.zod, paramsMutator);
    const mutatorImportStr = needsParamsImport
      ? buildMutatorImportStatement({
          // oxlint-disable-next-line typescript/no-non-null-assertion
          ...paramsMutator!,
          path: isSplit
            ? // oxlint-disable-next-line typescript/no-non-null-assertion
              adjustMutatorPathForDir(paramsMutator!.path, tagDir)
            : // oxlint-disable-next-line typescript/no-non-null-assertion
              paramsMutator!.path,
        })
      : undefined;
    const aliasExports = renderAliasExports(
      entry.name,
      aliasesByCanonical.get(entry.name) ?? [],
    );
    const refinementImportStatements = renderRefinementImportStatements(
      entry.imports ?? [],
      // Alias exports occupy bindings in this file too, so a refinement
      // import with an alias name must collide here, not at compile time.
      [rendered.content, aliasExports].filter(Boolean).join('\n'),
      [refImports, mutatorImportStr].filter(Boolean).join('\n'),
    );
    const imports = [
      ...(mutatorImportStr ? [mutatorImportStr] : []),
      ...(refImports ? [refImports] : []),
      ...(refinementImportStatements ? [refinementImportStatements] : []),
    ].join('\n');

    const fileContent =
      `${header}${getZodSchemaImportStatement(output.override.zod.variant)}\n` +
      (imports ? `${imports}\n\n` : '\n') +
      `${rendered.content}\n` +
      (aliasExports ? `\n${aliasExports}\n` : '');

    await writeGeneratedFile(
      filePath,
      addFormatTypeImports(fileContent, output.override),
    );
  }

  if (
    output.indexFiles &&
    !isSplit &&
    entriesToWrite.length > 0 &&
    !schemaOutputPlan
  ) {
    const schemaNames = entriesToWrite.map((e) => e.name);
    await writeZodSchemaIndex(
      schemasPath,
      fileExtension,
      header,
      schemaNames,
      output.namingConvention,
      true,
      output.tsconfig,
    );
  }

  if (isSplit) {
    const dirSchemas: WrittenSchemaInfo = new Map();
    for (const entry of entriesToWrite) {
      const dir = getSchemaDir(schemaTagMap, entry.name);
      if (!dirSchemas.has(dir)) dirSchemas.set(dir, []);
      // oxlint-disable-next-line typescript/no-non-null-assertion
      dirSchemas.get(dir)!.push(entry.name);
    }
    return dirSchemas;
  }

  return new Map([[ROOT_DIR, entriesToWrite.map((e) => e.name)]]);
}

/** Builds operation schemas for either single-file or split-file output. */
function generateZodSchemasFromVerbs(
  verbOptions: WriteZodSchemasFromVerbsInput,
  schemasPath: string,
  fileExtension: string,
  output: WriteZodOutputOptions,
  context: WriteZodSchemasFromVerbsContext,
  schemaTagMap?: SchemaTagMap,
  schemaOutputPlan?: SchemaOutputPlan,
  constNameRegistry?: Record<string, number>,
) {
  const isSplit = !!schemaTagMap;
  const zodContext = context as unknown as ContextSpec;
  const verbOptionsArray = Object.values(verbOptions);

  if (verbOptionsArray.length === 0) {
    return { schemasToWrite: [], uniqueVerbsSchemas: [] };
  }

  const isZodV4 = resolveIsZodV4(
    output.override.zod.version,
    output.packageJson,
  );
  const hasZodXor = supportsZodXor(output.packageJson);
  assertZodTarget({ variant: output.override.zod.variant, isZodV4 });
  const strict = output.override.zod.strict.body;
  const coerce = output.override.zod.coerce.body;
  const useReusableSchemas =
    output.override.zod.generateReusableSchemas === true;
  const useNamedParameters = output.override.useNamedParameters ?? false;

  const generateVerbsSchemas = verbOptionsArray.flatMap((verbOption) => {
    const operation = verbOption.originalOperation;
    const schemaExtension =
      verbOption.override?.zod.schemaExtension ??
      output.override.zod.schemaExtension;
    const shouldGenerate = {
      ...output.override.zod.generate,
      ...verbOption.override?.zod.generate,
    };

    const requestBody = operation.requestBody;
    // With `splitByContentType`, the verb is the variant of one media type,
    // named by `body.contentType`: select that entry, not the first JSON one.
    const splitContentType = verbOption.override?.splitByContentType
      ? verbOption.body?.contentType
      : undefined;
    const requestBodyContent =
      requestBody && 'content' in requestBody
        ? splitContentType &&
          Object.hasOwn(requestBody.content, splitContentType)
          ? { [splitContentType]: requestBody.content[splitContentType] }
          : requestBody.content
        : undefined;
    // Pick the first available body media type. JSON wins; otherwise fall back
    // to form-data / urlencoded so we still generate a `*Body` schema for
    // operations whose only payload is multipart (e.g. file uploads). Without
    // this, endpoints that import `${OperationName}Body` from the zod schemas
    // path resolve to a missing export. (issue #3066)
    const jsonBodyMedia =
      findMediaType(requestBodyContent, 'application/json') ??
      Object.entries(requestBodyContent ?? {}).find(
        ([contentType, media]) =>
          media.schema !== undefined &&
          /^application\/[^/;]+\+json$/.test(
            contentType.split(';')[0].trim().toLowerCase(),
          ),
      )?.[1];
    const formDataBodyMedia = findMediaType(
      requestBodyContent,
      'multipart/form-data',
    );
    const formUrlEncodedBodyMedia = findMediaType(
      requestBodyContent,
      'application/x-www-form-urlencoded',
    );
    const [bodyContentType, bodyMedia] = jsonBodyMedia
      ? (['application/json', jsonBodyMedia] as const)
      : formDataBodyMedia
        ? (['multipart/form-data', formDataBodyMedia] as const)
        : formUrlEncodedBodyMedia
          ? ([
              'application/x-www-form-urlencoded',
              formUrlEncodedBodyMedia,
            ] as const)
          : [undefined, undefined];
    const bodySchema = bodyMedia?.schema;

    const bodySchemas =
      shouldGenerate.body && bodySchema !== undefined
        ? [
            {
              name: `${pascal(verbOption.typeName)}Body`,
              schema: useReusableSchemas
                ? bodySchema
                : dereference(
                    bodySchema,
                    zodContext,
                    `${pascal(verbOption.typeName)}Body`,
                  ),
              bodyContentType,
              encoding: bodyMedia?.encoding,
            },
          ]
        : [];

    const parameters = operation.parameters;

    const resolvedParameters = parameters?.map((p) =>
      !isInlineSchema(p) && typeof p.$ref === 'string'
        ? resolveRef<OpenApiParameterObject>(p, zodContext).schema
        : p,
    );

    const pathParams = resolvedParameters?.filter(
      (p): p is OpenApiParameterObject => 'in' in p && p.in === 'path',
    );

    // Only emit a path-parameters schema when the client actually references a
    // named `${Op}PathParameters` type (`useNamedParameters`). Otherwise the
    // client inlines path params and the extra schema would be dead output.
    const pathParamsSchemas =
      useNamedParameters &&
      shouldGenerate.param &&
      pathParams &&
      pathParams.length > 0
        ? [
            {
              name: `${pascal(verbOption.typeName)}PathParameters`,
              schema: {
                type: 'object' as const,
                properties: Object.fromEntries(
                  pathParams
                    .filter(
                      (p): p is OpenApiParameterWithSchemaObject =>
                        // oxlint-disable-next-line typescript/no-unnecessary-condition
                        'schema' in p && p.schema !== undefined,
                    )
                    .map((p) => [
                      p.name,
                      useReusableSchemas
                        ? p.schema
                        : dereference(
                            p.schema,
                            zodContext,
                            `${pascal(verbOption.typeName)}PathParameters > ${p.name}`,
                          ),
                    ]),
                ) as Record<string, OpenApiSchemaObject>,
                required: pathParams
                  .filter((p) => p.required)
                  .map((p) => p.name)
                  // oxlint-disable-next-line typescript/no-unnecessary-condition
                  .filter((name): name is string => name !== undefined),
              },
            },
          ]
        : [];

    const queryParams = resolvedParameters?.filter(
      (p): p is OpenApiParameterObject => 'in' in p && p.in === 'query',
    );

    const queryParamsSchemas =
      shouldGenerate.query && queryParams && queryParams.length > 0
        ? [
            {
              name: `${pascal(verbOption.typeName)}Params`,
              schema: {
                type: 'object' as const,
                properties: Object.fromEntries(
                  queryParams
                    .filter(
                      (p): p is OpenApiParameterWithSchemaObject =>
                        // oxlint-disable-next-line typescript/no-unnecessary-condition
                        'schema' in p && p.schema !== undefined,
                    )
                    .map((p) => [
                      p.name,
                      useReusableSchemas
                        ? p.schema
                        : dereference(
                            p.schema,
                            zodContext,
                            `${pascal(verbOption.typeName)}Params > ${p.name}`,
                          ),
                    ]),
                ) as Record<string, OpenApiSchemaObject>,
                required: queryParams
                  .filter((p) => p.required)
                  .map((p) => p.name)
                  // oxlint-disable-next-line typescript/no-unnecessary-condition
                  .filter((name): name is string => name !== undefined),
              },
            },
          ]
        : [];

    const headerParams = resolvedParameters?.filter(
      (p): p is OpenApiParameterObject => 'in' in p && p.in === 'header',
    );

    const headerParamsSchemas =
      shouldGenerate.header && headerParams && headerParams.length > 0
        ? [
            {
              name: `${pascal(verbOption.typeName)}Headers`,
              schema: {
                type: 'object' as const,
                properties: Object.fromEntries(
                  headerParams
                    .filter(
                      (p): p is OpenApiParameterWithSchemaObject =>
                        // oxlint-disable-next-line typescript/no-unnecessary-condition
                        'schema' in p && p.schema !== undefined,
                    )
                    .map((p) => [
                      p.name,
                      useReusableSchemas
                        ? p.schema
                        : dereference(
                            p.schema,
                            zodContext,
                            `${pascal(verbOption.typeName)}Headers > ${p.name}`,
                          ),
                    ]),
                ) as Record<string, OpenApiSchemaObject>,
                required: headerParams
                  .filter((p) => p.required)
                  .map((p) => p.name)
                  // oxlint-disable-next-line typescript/no-unnecessary-condition
                  .filter((name): name is string => name !== undefined),
              },
            },
          ]
        : [];

    const responseSchemas = shouldGenerate.response
      ? [
          ...verbOption.response.types.success,
          ...verbOption.response.types.errors,
        ]
          .map((responseType) => {
            // Strip trailing `[]` array wrappers so inline item types (e.g.
            // `TestGet200Item[]`) pass the schema-identifier check and their
            // unwrapped item schema is written to the model directory.
            // Only unwrap when the array contains an inline (non-$ref) item
            // schema; leave component references (whose item is a $ref)
            // untouched so component schema writers handle them.
            const cleanName = responseType.value.replace(/(\[\])+$/, '');
            const hadArraySuffix = cleanName !== responseType.value;
            let cleanSchema: OpenApiSchemaObject | undefined =
              responseType.originalSchema;
            if (hadArraySuffix) {
              // Peel array layers to reach the innermost inline item schema.
              // Stop when the item is a $ref (component schema — let the
              // component schema writer handle it).
              //
              // The item is NOT required to carry a `type`: a composed item
              // (`allOf`/`oneOf`/`anyOf`) has none, and demanding one left the
              // array unpeeled, so the entry was discarded below and no schema
              // was written — while the client still imported the `<Op>200Item`
              // name the TS side aliases for it (#2993). `isInlineSchema` plus the
              // `$ref` check already excludes component references, which is
              // the only thing this loop needs to stop at.
              while (
                cleanSchema &&
                typeof cleanSchema === 'object' &&
                'type' in cleanSchema &&
                cleanSchema.type === 'array' &&
                cleanSchema.items &&
                typeof cleanSchema.items === 'object' &&
                isInlineSchema(cleanSchema.items) &&
                !('$ref' in cleanSchema.items)
              ) {
                cleanSchema = cleanSchema.items;
              }
              // If the loop didn't fully unwrap (still an array, or item is a
              // $ref), discard — the component schema writer handles it.
              if (
                !cleanSchema ||
                (typeof cleanSchema === 'object' &&
                  'type' in cleanSchema &&
                  cleanSchema.type === 'array')
              ) {
                cleanSchema = undefined;
              }
            }
            return {
              isRef: responseType.isRef,
              cleanName,
              cleanSchema,
            };
          })
          .filter(
            (
              entry,
            ): entry is typeof entry & { cleanSchema: OpenApiSchemaObject } =>
              entry.cleanSchema !== undefined &&
              !entry.isRef &&
              isValidSchemaIdentifier(entry.cleanName) &&
              !isPrimitiveSchemaName(entry.cleanName),
          )
          .map((entry) => ({
            name: entry.cleanName,
            schema: useReusableSchemas
              ? entry.cleanSchema
              : dereference(entry.cleanSchema, zodContext, entry.cleanName),
          }))
      : [];

    return dedupeSchemasByName([
      ...bodySchemas,
      ...pathParamsSchemas,
      ...queryParamsSchemas,
      ...headerParamsSchemas,
      ...responseSchemas,
    ]).map((s) => ({
      ...s,
      schemaExtension,
      verbTagDir: isSplit
        ? kebab(verbOption.tags?.[0] ?? DefaultTag)
        : ROOT_DIR,
    }));
  });

  const uniqueVerbsSchemas = dedupeSchemasByName(generateVerbsSchemas);
  const schemasToWrite: ZodSchemaFileToWrite[] = [];

  for (const entry of uniqueVerbsSchemas) {
    // Pure-ref wrapper skip: if the underlying schema is just `{ $ref: ... }` AND
    // the flag is on, don't emit a per-operation wrapper file. Consumers import
    // the named component schema directly.
    if (
      useReusableSchemas &&
      entry.schema &&
      typeof (entry.schema as { $ref?: unknown }).$ref === 'string' &&
      Object.keys(entry.schema).length === 1
    ) {
      continue;
    }

    const { name, schema } = entry;
    const fileName = conventionName(name, output.namingConvention);
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    const tagDir = entry.verbTagDir ?? ROOT_DIR;
    const filePath = schemaOutputPlan
      ? getZodSchemaFilePath(
          name,
          schemasPath,
          fileExtension,
          output.namingConvention,
          schemaOutputPlan,
          isSplit ? schemaTagMap : undefined,
          isSplit ? tagDir : undefined,
        )
      : isSplit
        ? path.join(schemasPath, tagDir, `${fileName}${fileExtension}`)
        : path.join(schemasPath, `${fileName}${fileExtension}`);

    // multipart/form-data bodies need file-aware overrides so binary fields
    // become `z.instanceof(File)` instead of plain strings.
    const isFormDataBody =
      'bodyContentType' in entry &&
      entry.bodyContentType === 'multipart/form-data';

    const zodDefinition: ZodValidationSchemaDefinition = isFormDataBody
      ? generateFormDataZodSchema(
          schema,
          zodContext,
          name,
          strict,
          isZodV4,
          'encoding' in entry
            ? (entry.encoding as
                | Record<string, { contentType?: string }>
                | undefined)
            : undefined,
          useReusableSchemas,
          entry.schemaExtension,
          constNameRegistry,
        )
      : generateZodValidationSchemaDefinition(
          schema,
          zodContext,
          name,
          strict,
          isZodV4,
          {
            required: true,
            useReusableSchemas,
            schemaExtension: entry.schemaExtension,
            constNameRegistry,
          },
        );

    const parsedZodDefinition = parseZodValidationSchemaDefinition(
      zodDefinition,
      zodContext,
      coerce,
      strict,
      isZodV4,
      undefined,
      undefined,
      output.override.zod.variant,
      output.override.zod.exactOptional,
      hasZodXor,
    );

    // Operation schemas sit at the top of the dependency graph, so any
    // `__REF_<name>__` sentinel resolves to a direct (non-lazy) reference.
    // Rewrite them to bare identifiers and emit the matching imports, the
    // same way `generateZod` does for the operation files (issue #3463).
    let zodExpression = parsedZodDefinition.zod;
    let importStatements: string[] | undefined;
    if (useReusableSchemas && parsedZodDefinition.usedRefs.size > 0) {
      zodExpression = rewriteSentinelsToDirect(zodExpression);
      const importExt = getImportExtension(fileExtension, output.tsconfig);
      importStatements = [...parsedZodDefinition.usedRefs]
        .filter((refName) => refName !== name)
        .toSorted()
        .map((refName) => {
          const importedFile = conventionName(refName, output.namingConvention);
          const importPath = schemaOutputPlan
            ? schemaOutputPlan.importPathFor(name, refName)
            : isSplit
              ? computeCrossDirImportPath(
                  schemasPath,
                  tagDir,
                  getSchemaDir(schemaTagMap, refName),
                  importedFile,
                  importExt,
                )
              : `./${importedFile}${importExt}`;
          return `import { ${refName} } from '${importPath}';`;
        });
    }

    schemasToWrite.push({
      schemaName: name,
      filePath,
      consts: parsedZodDefinition.consts,
      zodExpression,
      importStatements,
      imports: parsedZodDefinition.imports,
    });
  }

  return { schemasToWrite, uniqueVerbsSchemas };
}

export async function writeZodSchemasFromVerbs(
  verbOptions: WriteZodSchemasFromVerbsInput,
  schemasPath: string,
  fileExtension: string,
  header: string,
  output: WriteZodOutputOptions,
  context: WriteZodSchemasFromVerbsContext,
  schemaTagMap?: SchemaTagMap,
  schemaOutputPlan?: SchemaOutputPlan,
): Promise<WrittenSchemaInfo> {
  const isSplit = !!schemaTagMap;
  const useReusableSchemas =
    output.override.zod.generateReusableSchemas === true;
  const { schemasToWrite, uniqueVerbsSchemas } = generateZodSchemasFromVerbs(
    verbOptions,
    schemasPath,
    fileExtension,
    output,
    context,
    schemaTagMap,
    schemaOutputPlan,
  );
  if (Object.keys(verbOptions).length === 0) return new Map();

  const groupedSchemasToWrite = groupSchemasByFilePath(schemasToWrite);

  for (const schemaGroup of groupedSchemasToWrite) {
    const fileContent = generateZodSchemaFileContent(
      header,
      schemaGroup,
      output.override.zod.variant,
    );

    await writeGeneratedFile(
      schemaGroup[0].filePath,
      addFormatTypeImports(fileContent, output.override),
    );
  }

  const writtenSchemaNames = groupedSchemasToWrite.map(
    (schemaGroup) => schemaGroup[0].schemaName,
  );

  if (
    output.indexFiles &&
    !isSplit &&
    uniqueVerbsSchemas.length > 0 &&
    !schemaOutputPlan
  ) {
    await writeZodSchemaIndex(
      schemasPath,
      fileExtension,
      header,
      writtenSchemaNames,
      output.namingConvention,
      true,
      output.tsconfig,
    );
  }

  if (isSplit) {
    const dirSchemas: WrittenSchemaInfo = new Map();
    for (const entry of uniqueVerbsSchemas) {
      // Skip pure-$ref wrappers that were not written as files. The writing
      // loop above applies the same condition via `continue`; without it
      // here, the tag barrel would re-export non-existent files.
      if (
        useReusableSchemas &&
        entry.schema &&
        typeof (entry.schema as { $ref?: unknown }).$ref === 'string' &&
        Object.keys(entry.schema).length === 1
      ) {
        continue;
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      const dir = entry.verbTagDir ?? ROOT_DIR;
      if (!dirSchemas.has(dir)) dirSchemas.set(dir, []);
      // oxlint-disable-next-line typescript/no-non-null-assertion
      dirSchemas.get(dir)!.push(entry.name);
    }
    return dirSchemas;
  }

  return new Map([[ROOT_DIR, writtenSchemaNames]]);
}

/** Writes component and operation schemas to one module, preserving dependency order. */
export async function writeZodSchemasSingle(
  builder: WriteZodSchemasInput,
  verbOptions: WriteZodSchemasFromVerbsInput,
  schemasPath: string,
  fileExtension: string,
  header: string,
  output: WriteZodOutputOptions,
  context: WriteZodSchemasFromVerbsContext,
  paramsMutator?: GeneratorMutator,
): Promise<void> {
  // Operation and component schemas land in one module, so their constraint
  // consts must be deduplicated against each other.
  const constNameRegistry: Record<string, number> = {};
  const { schemasToWrite } = generateZodSchemasFromVerbs(
    verbOptions,
    schemasPath,
    fileExtension,
    output,
    context,
    undefined,
    undefined,
    constNameRegistry,
  );
  const operationNames = new Set(
    schemasToWrite.map((entry) => entry.schemaName),
  );
  const refinementImports: GeneratorImport[] = [];
  const components = generateZodSchemasInline(
    {
      ...builder,
      schemas: builder.schemas.filter(
        (schema) => !operationNames.has(schema.name),
      ),
    },
    output,
    false,
    paramsMutator,
    true,
    constNameRegistry,
    refinementImports,
  );
  const operations = generateZodSchemaFileContent(
    '',
    schemasToWrite.map((entry) => ({ ...entry, importStatements: undefined })),
    output.override.zod.variant,
    false,
    refinementImports,
  );
  const refinementImportStatements = renderRefinementImportStatements(
    refinementImports,
    `${components}${operations}`,
  );
  const importBlock = [
    getZodSchemaImportStatement(output.override.zod.variant),
    ...(refinementImportStatements ? [refinementImportStatements] : []),
  ].join('\n');
  await writeGeneratedFile(
    namesAFile(schemasPath)
      ? schemasPath
      : path.join(schemasPath, `index${fileExtension}`),
    addFormatTypeImports(
      `${header}${importBlock}\n\n${components}${operations}`,
      output.override,
    ),
  );
}
