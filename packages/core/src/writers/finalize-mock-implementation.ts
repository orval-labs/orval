import type {
  FinalizeMockImplementationOptions,
  GeneratorImport,
  GeneratorMockOutput,
  GlobalTypeContext,
  StrictMockSchemaKind,
} from '../types';

type MockOutputWithStrictNames = Pick<
  GeneratorMockOutput,
  'strictMockSchemaTypeNames' | 'strictMockSchemaKinds'
>;

export function getFinalizeMockImplementationOptions(
  context: GlobalTypeContext,
  mockOutputs: MockOutputWithStrictNames | readonly MockOutputWithStrictNames[],
): FinalizeMockImplementationOptions {
  const outputs: readonly MockOutputWithStrictNames[] = Array.isArray(
    mockOutputs,
  )
    ? mockOutputs
    : [mockOutputs];
  const strictSchemaTypeNames = [
    ...new Set(
      outputs.flatMap(
        (mockOutput) => mockOutput.strictMockSchemaTypeNames ?? [],
      ),
    ),
  ];
  // oxlint-disable-next-line unicorn/no-array-reduce
  const strictMockSchemaKinds = outputs.reduce<
    Record<string, StrictMockSchemaKind>
  >((acc, mockOutput) => {
    if (!mockOutput.strictMockSchemaKinds) {
      return acc;
    }
    for (const [name, kind] of Object.entries(
      mockOutput.strictMockSchemaKinds,
    )) {
      acc[name] ??= kind;
    }
    return acc;
  }, {});

  return {
    mockOptions: context.output.override.mock,
    context,
    strictSchemaTypeNames:
      strictSchemaTypeNames.length > 0 ? strictSchemaTypeNames : undefined,
    strictMockSchemaKinds:
      Object.keys(strictMockSchemaKinds).length > 0
        ? strictMockSchemaKinds
        : undefined,
  };
}

/** Drop schema-factory `{Schema}Mock` type imports that are declared locally. */
export function filterLocalStrictMockTypeImports(
  imports: readonly GeneratorImport[],
  strictSchemaTypeNames?: readonly string[],
): GeneratorImport[] {
  if (!strictSchemaTypeNames?.length) {
    return [...imports];
  }

  const localMockTypeNames = new Set(
    strictSchemaTypeNames.map((name) => `${name}Mock`),
  );

  return imports.filter(
    (imp) =>
      !(imp.schemaFactory && !imp.values && localMockTypeNames.has(imp.name)),
  );
}
