import path from 'node:path';

import {
  filterUsedMutators,
  generateImports,
  generateModelsInline,
  generateMutatorImports,
} from '../generators';
import { getGlobalTypeNames, qualifyTemplate } from '../getters/scalar';
import { getModuleIdentifiers } from '../schema-graph/inline-module';
import type {
  GlobalTypeContext,
  GeneratorDependency,
  GeneratorImport,
  GeneratorMutator,
  GeneratorSchema,
  NormalizedOutputOptions,
  WriteSpecBuilder,
} from '../types';
import { conventionName, getFileInfo, upath } from '../utils';
import { escapeRegExp } from '../utils/string';
import { writeGeneratedFile } from './file';
import { mergeGeneratorImports } from './mock-imports';
import { getOrvalGeneratedTypes, getTypedResponse } from './types';

/**
 * Keeps only the imports whose name or alias appears in `implementation`, so
 * an import pulled in by another tag or operation does not leak into a file
 * that never references it.
 */
export function filterImportsUsedInImplementation(
  imports: GeneratorImport[],
  implementation: string,
): GeneratorImport[] {
  if (!imports.some((imp) => imp.alias || imp.name)) return [];

  // JavaScript's word boundaries use ASCII word characters without the `u`
  // and `i` flags. Index those words once for the common identifier case.
  const words = new Set(implementation.match(/\w+/g) ?? []);
  const isUsed = (part: string | undefined): boolean => {
    if (!part) return false;
    if (!/\W/.test(part)) return words.has(part);

    // `\b` fails next to a non-word character such as `$`, so `DateTime$;`
    // would not match. Bound the name by identifier characters instead.
    return new RegExp(
      String.raw`(?<![\w$])${escapeRegExp(part)}(?![\w$])`,
    ).test(implementation);
  };

  return imports.filter((imp) => {
    return isUsed(imp.alias) || isUsed(imp.name);
  });
}

// Comments and quoted strings, matched together so that `//` in a string and
// a quote in a comment are not mistaken for the other. Template literals are
// kept, since a template literal type can reference a type.
const COMMENT_OR_STRING =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;

// A property key: a name before `:` or `?:` that opens a line or follows `{`,
// `,`, `;` or `readonly`. The `?` of a conditional expression never precedes it.
const PROPERTY_KEY =
  /(^|[{,;]|\breadonly)(\s*)[A-Za-z_$][\w$]*(?=\s*\??\s*:)/gm;

/** `code` without the comments, strings and property keys a name can match. */
const getReferenceText = (code: string): string =>
  code.replaceAll(COMMENT_OR_STRING, ' ').replaceAll(PROPERTY_KEY, '$1$2');

interface InlineModelImportOptions {
  /** Code written above the models, whose bindings need no import. */
  precedingContent?: string;
  /** Rewrites import paths for a file outside the target's directory. */
  rebase?: (imports: GeneratorImport[]) => GeneratorImport[];
}

/**
 * The import block for component models written inline, into the client file
 * or into a sibling `*.schemas` file. Only external imports that the rendered
 * models reference outside comments, strings and property keys are kept: a
 * mapped type can disappear when a literal is rendered. Names bound in `models` or `precedingContent`, such as factories
 * declared in the same file, are skipped.
 */
export function generateInlineModelImports(
  schemas: GeneratorSchema[],
  models: string,
  { precedingContent = '', rebase }: InlineModelImportOptions = {},
): string {
  const modelImports = schemas.flatMap((schema) =>
    schema.imports.filter((imp) => !!imp.importPath),
  );
  if (modelImports.length === 0) return '';

  const bound = getModuleIdentifiers(precedingContent + models);
  const missing = filterImportsUsedInImplementation(
    mergeGeneratorImports(modelImports),
    getReferenceText(models),
  ).filter((imp) => !bound.has(imp.alias ?? imp.name));
  if (missing.length === 0) return '';

  return (
    generateImports({ imports: rebase ? rebase(missing) : missing }) + '\n\n'
  );
}

/** Component models for a standalone `*.schemas` file, below their imports. */
export function generateInlineModelsWithImports(
  schemas: GeneratorSchema[],
  options?: Pick<InlineModelImportOptions, 'precedingContent' | 'rebase'>,
): string {
  const models = generateModelsInline(schemas);
  return generateInlineModelImports(schemas, models, options) + models;
}

/** Resolves target path parts with the spec title as the fallback filename. */
export function getTargetFileInfo(
  builder: Pick<WriteSpecBuilder, 'info'>,
  output: NormalizedOutputOptions,
) {
  return getFileInfo(output.target, {
    backupFilename: conventionName(
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      builder.info.title ?? 'filename',
      output.namingConvention,
    ),
    extension: output.fileExtension,
  });
}

/** Writes a standalone `*.schemas` file when a mode emits one. */
export async function writeStandaloneSchemasFile({
  schemasPath,
  header,
  schemas,
  generateSchemasInline,
}: {
  schemasPath?: string;
  header: string;
  schemas: GeneratorSchema[];
  generateSchemasInline?: () => string;
}): Promise<void> {
  if (!schemasPath) return;

  const content = generateSchemasInline
    ? header + generateSchemasInline()
    : header + generateInlineModelsWithImports(schemas);
  await writeGeneratedFile(schemasPath, content);
}

/** The client's import header for one implementation file. */
export async function generateClientImports({
  builder,
  output,
  implementation,
  imports,
  projectName,
  isAllowSyntheticDefaultImports,
}: {
  builder: Pick<WriteSpecBuilder, 'imports'>;
  output: NormalizedOutputOptions;
  implementation: string;
  imports: readonly GeneratorDependency[];
  projectName?: string;
  isAllowSyntheticDefaultImports: boolean;
}): Promise<string> {
  return await builder.imports({
    client: output.client,
    implementation,
    imports,
    projectName,
    hasSchemaDir: !!output.schemas,
    isAllowSyntheticDefaultImports,
    hasGlobalMutator: !!output.override.mutator,
    hasTagsMutator: Object.values(output.override.tags).some(
      (tag) => !!tag?.mutator,
    ),
    hasParamsSerializerOptions: !!output.override.paramsSerializerOptions,
    packageJson: output.packageJson,
    output,
  });
}

export interface TargetMutators {
  mutators?: GeneratorMutator[];
  clientMutators?: GeneratorMutator[];
  formData?: GeneratorMutator[];
  formUrlEncoded?: GeneratorMutator[];
  paramsSerializer?: GeneratorMutator[];
  paramsFilter?: GeneratorMutator[];
  fetchReviver?: GeneratorMutator[];
}

/**
 * Import statements for every mutator kind a target carries, in the order
 * the generated file declares them. A configured `paramsSerializer`,
 * `paramsFilter`, `formData`, `formUrlEncoded` or `fetch.jsonReviver` is
 * attached to every operation, so those kinds are matched against
 * `implementation` and a file whose operations never call one does not
 * import it. Client mutators are always imported: a client may call them
 * from code outside `implementation`, as the zod client does for its params
 * mutator in inline component schemas.
 */
export function generateTargetMutatorImports(
  target: TargetMutators,
  implementation: string,
  oneMore?: boolean,
): string {
  const emittedValueImports = new Set<string>();
  const emittedTypeImports = new Set<string>();
  let data = '';

  if (target.mutators) {
    data += generateMutatorImports({
      mutators: target.mutators,
      implementation,
      oneMore,
      emittedValueImports,
      emittedTypeImports,
    });
  }

  if (target.clientMutators) {
    data += generateMutatorImports({
      mutators: target.clientMutators,
      oneMore,
      emittedValueImports,
      emittedTypeImports,
    });
  }

  const optionalMutators = [
    target.formData,
    target.formUrlEncoded,
    target.paramsSerializer,
    target.paramsFilter,
    target.fetchReviver,
  ].flatMap((mutators) => mutators ?? []);

  if (optionalMutators.length > 0) {
    data += generateMutatorImports({
      mutators: filterUsedMutators(optionalMutators, implementation),
      oneMore,
      emittedValueImports,
      emittedTypeImports,
    });
  }

  return data;
}

/**
 * Local type declarations an implementation relies on (`NonReadonly<>`,
 * `TypedResponse<>`), emitted only when the implementation uses them.
 */
export function generateOrvalHelperTypes(
  implementation: string,
  context: GlobalTypeContext,
): string {
  let data = '';

  if (implementation.includes('NonReadonly<')) {
    data += qualifyTemplate(
      getOrvalGeneratedTypes(
        context.output.override.useReadonlyArrays,
        getGlobalTypeNames(context).blob,
      ),
      context,
    );
    data += '\n';
  }

  if (implementation.includes('TypedResponse<')) {
    data += qualifyTemplate(getTypedResponse(), context);
    data += '\n';
  }

  return data;
}

/**
 * Rewrites relative import paths, written from `dirname`, for a file elsewhere.
 * The specifier keeps its own suffix: generated imports already carry their
 * import extension, and a configured module such as `./datetime` has none.
 */
export function rebaseRelativeImportPaths(
  imports: GeneratorImport[],
  { dirname, importerPath }: { dirname: string; importerPath: string },
): GeneratorImport[] {
  return imports.map((imp) => {
    if (!imp.importPath?.startsWith('.')) return imp;
    return {
      ...imp,
      importPath: upath.getRelativeImportPath(
        importerPath,
        path.resolve(dirname, imp.importPath),
        true,
      ),
    };
  });
}
