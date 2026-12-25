import {
  generateMutator,
  getReferencedIdentifiers,
  type NormalizedOptions,
  OutputMode,
  type WriteModeProps,
  type WriteSpecBuilder,
} from '@orval/core';

// The Zod writers form a self-contained chunk. Load them only for Zod schema
// output so ordinary client generation does not evaluate their dependencies.
let zodWritersModuleCache:
  | Promise<typeof import('./write-zod-specs')>
  | undefined;

export const loadZodWriters = () =>
  (zodWritersModuleCache ??= import('./write-zod-specs'));

export function isSchemaValidatorClient(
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

/**
 * Whether the component schemas of the zod, valibot or effect client are
 * written in the module of the operations, or in the schemas file beside it.
 */
export function shouldGenerateSchemasInline(
  builder: WriteSpecBuilder,
  output: NormalizedOptions['output'],
): boolean {
  const hasOperations = Object.keys(builder.operations).length > 0;
  return (
    shouldGenerateZodSchemasInline(output, hasOperations) ||
    shouldGenerateValibotSchemasInline(output, builder.spec) ||
    shouldGenerateEffectSchemasInline(output, builder.operations)
  );
}

/**
 * What a mode writer calls to generate those schemas, or `undefined` when there
 * are none.
 */
export async function createSchemasInlineGenerator(
  builder: WriteSpecBuilder,
  output: NormalizedOptions['output'],
  workspace: string,
): Promise<WriteModeProps['generateSchemasInline']> {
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
  const operationsUseZod = Object.values(builder.operations).some((operation) =>
    /\bzod\b/.test(operation.implementation),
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
  const zodWriters = needZodSchemasInline ? await loadZodWriters() : undefined;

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

  return needZodSchemasInline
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
        : undefined;
}
