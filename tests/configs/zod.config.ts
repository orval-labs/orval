import type { OutputMode, ZodVariantOption } from '@orval/core';
import { defineConfig } from 'orval';

const MODELS = '../generated/zod/model-type-checks-models/model';
// A dot in the name of the models directory is not an extension.
const DOTTED_MODELS =
  '../generated/zod/model-type-checks-options-models/model.gen';

interface ModelTypeChecksProjectOptions {
  mode?: OutputMode;
  variant?: ZodVariantOption;
  exactOptional?: boolean;
  input?: string;
  models?: string;
  useBigInt?: boolean;
  useReadonlyArrays?: boolean;
  fileExtension?: string;
}

// The checks the option writes compile against the models of the next project.
const modelTypeChecksProject = (
  name: string,
  {
    mode,
    variant,
    exactOptional,
    input = 'zod-model-type-checks',
    models = MODELS,
    useBigInt,
    useReadonlyArrays,
    fileExtension,
  }: ModelTypeChecksProjectOptions = {},
) => ({
  output: {
    target: `../generated/zod/${name}/${name}${fileExtension ?? '.ts'}`,
    ...(fileExtension ? { fileExtension } : {}),
    client: 'zod' as const,
    clean: true,
    formatter: 'prettier' as const,
    ...(mode ? { mode } : {}),
    override: {
      zod: {
        generateReusableSchemas: true,
        ...(variant ? { variant } : {}),
        ...(exactOptional ? { exactOptional } : {}),
      },
      ...(useBigInt ? { useBigInt } : {}),
      ...(useReadonlyArrays ? { useReadonlyArrays } : {}),
      modelTypeChecks: { models },
    },
  },
  input: { target: `../specifications/${input}.yaml` },
});

export default defineConfig({
  logLevel: 'error',
  basic: {
    output: {
      target: '../generated/zod/basic',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/circular.yaml',
    },
  },
  emptyCombiners: {
    output: {
      target: '../generated/zod/empty-combiners/endpoints.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/all-of-without-type.yaml',
    },
  },
  petstore: {
    output: {
      target: '../generated/zod/petstore/endpoints.ts',
      schemas: '../generated/zod/petstore/model',
      client: 'zod',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
      override: {
        transformer: '../transformers/add-version.js',
      },
    },
  },
  petstoreTagsSplit: {
    output: {
      target: '../generated/zod/petstore-tags-split/endpoints.ts',
      schemas: '../generated/zod/petstore-tags-split/model',
      mock: true,
      mode: 'tags-split',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreSplit: {
    output: {
      target: '../generated/zod/split/endpoints.ts',
      schemas: '../generated/zod/split/model',
      mock: true,
      mode: 'split',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTags: {
    output: {
      target: '../generated/zod/tags/endpoints.ts',
      schemas: '../generated/zod/tags/model',
      mock: true,
      mode: 'tags',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  nestedArrays: {
    output: {
      target: '../generated/zod/nested-arrays',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/arrays.yaml',
    },
  },
  strictMode: {
    output: {
      target: '../generated/zod/strict-mode/strict-mode.ts',
      client: 'zod',
      override: {
        zod: {
          strict: {
            response: true,
            query: true,
            header: true,
            param: true,
            body: true,
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/circular.yaml',
    },
  },
  coerce: {
    output: {
      target: '../generated/zod/coerce/coerce.ts',
      client: 'zod',
      override: {
        zod: {
          coerce: {
            response: true,
            query: true,
            header: true,
            param: true,
            body: true,
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/circular.yaml',
    },
  },
  preprocess: {
    output: {
      target: '../generated/zod/preprocess/preprocess.ts',
      client: 'zod',
      override: {
        zod: {
          preprocess: {
            response: {
              name: 'stripNill',
              path: '../mutators/zod-preprocess.ts',
            },
            query: {
              name: 'stripNill',
              path: '../mutators/zod-preprocess.ts',
            },
            param: {
              name: 'stripNill',
              path: '../mutators/zod-preprocess.ts',
            },
            header: {
              name: 'stripNill',
              path: '../mutators/zod-preprocess.ts',
            },
            body: {
              name: 'stripNill',
              path: '../mutators/zod-preprocess.ts',
            },
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  additionalProperties: {
    output: {
      target: '../generated/zod/additional-properties',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/translation.yaml',
    },
  },
  typedArraysTuplesV31: {
    output: {
      target:
        '../generated/zod/typed-arrays-tuples-v3-1/typed-arrays-tuples-v3-1.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/typed-arrays-tuples-v3-1.yaml',
    },
  },
  importFromSubdirectory: {
    output: {
      target:
        '../generated/zod/import-from-subdirectory/import-from-subdirectory.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/import-from-subdirectory/petstore.yaml',
      parserOptions: { externalRefs: { allow: ['*'] } },
    },
  },
  dateTimeOptions: {
    output: {
      target: '../generated/zod/date-time-options/date-time-options.ts',
      client: 'zod',
      override: {
        zod: {
          dateTimeOptions: {
            offset: true,
            precision: 3,
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/format.yaml',
    },
  },
  timeOptions: {
    output: {
      target: '../generated/zod/time-options/time-options.ts',
      client: 'zod',
      override: {
        zod: {
          timeOptions: {
            precision: -1,
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/format.yaml',
    },
  },
  enums: {
    output: {
      target: '../generated/zod/enums/enums.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/enums.yaml',
    },
  },
  'enums-v3': {
    output: {
      target: '../generated/zod/enums-v3/enums-v3.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
      override: {
        zod: {
          version: 3,
        },
      },
    },
    input: {
      target: '../specifications/enums.yaml',
    },
  },
  // Mini is Zod 4-only; `variant: 'mini'` renders `zod/enum` from `zod/mini`.
  // `enums-mini` exists so Mini output is generated and typechecked in CI:
  // the compile-time fixture in tests/regressions/zod-enums-mini.ts asserts a
  // Mini enum member keeps its literal type (see #3852).
  'enums-mini': {
    output: {
      target: '../generated/zod/enums-mini/enums-mini.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
      override: {
        zod: {
          variant: 'mini',
        },
      },
    },
    input: {
      target: '../specifications/enums.yaml',
    },
  },
  // A `oneOf` of `const` branches renders as a union of literals, where the
  // only place member metadata can go is the zod v4 registry. The three
  // configs cover the three renderings: v4 classic `.meta()`, Mini
  // `.check(zod.meta())`, and v3, which has no registry and keeps
  // `.describe()`.
  'enum-const-metadata': {
    output: {
      target: '../generated/zod/enum-const-metadata/enum-const-metadata.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/enum-const-metadata.yaml',
    },
  },
  'enum-const-metadata-v3': {
    output: {
      target:
        '../generated/zod/enum-const-metadata-v3/enum-const-metadata-v3.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
      override: {
        zod: {
          version: 3,
        },
      },
    },
    input: {
      target: '../specifications/enum-const-metadata.yaml',
    },
  },
  'enum-const-metadata-mini': {
    output: {
      target:
        '../generated/zod/enum-const-metadata-mini/enum-const-metadata-mini.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
      override: {
        zod: {
          variant: 'mini',
        },
      },
    },
    input: {
      target: '../specifications/enum-const-metadata.yaml',
    },
  },
  'nullable-any-of-refs': {
    output: {
      target: '../generated/zod/nullable-any-of-refs/nullable-any-of-refs.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/nullable-any-of-refs.yaml',
    },
  },
  'nullable-oneof-enums': {
    output: {
      target: '../generated/zod/nullable-oneof-enums/nullable-oneof-enums.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/nullable-oneof-enums.yaml',
    },
  },
  // `generateXor` emits `oneOf` as `zod.xor`; it is opt-in because
  // non-strict object branches can overlap (#4395).
  'generate-xor': {
    output: {
      target: '../generated/zod/generate-xor/generate-xor.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
      override: {
        zod: {
          generateXor: true,
        },
      },
    },
    input: {
      target: '../specifications/nullable-oneof-enums.yaml',
    },
  },
  'multiline-default': {
    output: {
      target: '../generated/zod/multiline-default/multiline-default.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/multiline-default.yaml',
  },
  pattern: {
    output: {
      target: '../generated/zod/pattern/pattern.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/pattern.yaml',
  },
  'pattern-and-format': {
    output: {
      target: '../generated/zod/pattern-and-format/pattern-and-format.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/pattern-and-format.yaml',
  },
  'required-default-values': {
    output: {
      target:
        '../generated/zod/required-default-values/required-default-values.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/zod-required-default-values.yaml',
  },
  brandedTypes: {
    output: {
      target: '../generated/zod/branded-types/branded-types.ts',
      client: 'zod',
      override: {
        zod: {
          useBrandedTypes: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  companionTypes: {
    output: {
      target: '../generated/zod/companion-types/companion-types.ts',
      client: 'zod',
      override: {
        zod: {
          generateCompanionTypes: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // `tests` installs Zod 4, so without the pin companion types are only ever
  // snapshot-checked against Zod 4 syntax. This config proves the aliases also
  // emit alongside Zod 3-style schemas (`zod.input`/`zod.output` exist in both
  // majors).
  companionTypesV3: {
    output: {
      target: '../generated/zod/companion-types-v3/companion-types-v3.ts',
      client: 'zod',
      override: {
        zod: {
          version: 3,
          generateCompanionTypes: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'components-only': {
    output: {
      target: '../generated/zod/components-only/components-only.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/components-only.yaml',
  },
  'schemas-false': {
    output: {
      target: '../generated/zod/schemas-false/endpoints.ts',
      client: 'zod',
      schemas: false,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'issue-3027-suffix': {
    output: {
      target: '../generated/zod/issue-3027-suffix/issue-3027.ts',
      client: 'zod',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3027/issue-3027.yaml',
      parserOptions: { externalRefs: { allow: ['*'] } },
    },
  },
  'issue-3171': {
    output: {
      target: '../generated/zod/issue-3171/issue-3171.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/issue-3171.yaml',
  },
  'issue-3505': {
    output: {
      target: '../generated/zod/issue-3505/issue-3505.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/issue-3505.yaml',
  },
  // The next two configs pin `override.zod.version` to prove the explicit target
  // wins over installed-version detection. `tests` installs Zod 4, so:
  //   - `version: 3` must still emit Zod 3 syntax (`.strict()`,
  //     `zod.string().email()`), which remains valid (deprecated) under Zod 4.
  //   - `version: 4` emits Zod 4 syntax (`zod.strictObject`, `zod.email()`).
  // The api-generation spec asserts the two outputs diverge accordingly.
  'force-version-3': {
    output: {
      target: '../generated/zod/force-version-3/force-version-3.ts',
      client: 'zod',
      override: {
        zod: {
          version: 3,
          strict: { body: true, response: true },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'force-version-4': {
    output: {
      target: '../generated/zod/force-version-4/force-version-4.ts',
      client: 'zod',
      override: {
        zod: {
          version: 4,
          strict: { body: true, response: true },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'inline-enum-array': {
    output: {
      target: '../generated/zod/inline-enum-array/endpoints.ts',
      schemas: '../generated/zod/inline-enum-array/model',
      client: 'zod',
      clean: true,
    },
    input: {
      target: '../specifications/inline-enum-array/petstore.yaml',
    },
  },
  // A composed (`allOf`/`oneOf`) array item carries no `type`, which used to
  // stop the response array from being peeled — the client imported
  // `<Op>200Item` but no zod schema was written for it (#2993). The plain and
  // `$ref` items in the same spec pin the two neighbouring behaviours.
  'composed-array-items': {
    output: {
      target: '../generated/zod/composed-array-items/endpoints.ts',
      schemas: {
        path: '../generated/zod/composed-array-items/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        fetch: { runtimeValidation: true },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/zod-composed-array-items.yaml',
    },
  },
  // The validator's view of the typeless parts: `instanceof(Blob)` here has to
  // agree with the `Blob | File` the type generator emits (#4157).
  'typeless-content-keywords': {
    output: {
      target: '../generated/zod/typeless-content-keywords/endpoints.ts',
      schemas: '../generated/zod/typeless-content-keywords/model',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/typeless-content-keywords.yaml',
    },
  },
  // The validator's view of the same document: `instanceof(Blob)` here has to
  // agree with the `Blob | File | null` the type generator emits (#4141).
  'nullable-binary-parts': {
    output: {
      target: '../generated/zod/nullable-binary-parts/endpoints.ts',
      schemas: '../generated/zod/nullable-binary-parts/model',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/nullable-binary-parts.yaml',
    },
  },
  // `namingConvention.properties` renames object keys through a `.transform()`:
  // the schema still validates the spec's (wire) keys, while `zod.output`
  // carries the converted names the TypeScript models use (#4226).
  'issue-4226': {
    output: {
      target: '../generated/zod/issue-4226/endpoints.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
      override: {
        namingConvention: { properties: 'camelCase' },
        zod: {
          generateDiscriminatedUnion: true,
          strict: { body: true, response: true },
        },
      },
    },
    input: {
      target: '../specifications/issue-4226/spec.yaml',
    },
  },
  'issue-4226-mini': {
    output: {
      target: '../generated/zod/issue-4226-mini/endpoints.ts',
      client: 'zod',
      clean: true,
      formatter: 'prettier',
      override: {
        namingConvention: { properties: 'camelCase' },
        zod: {
          variant: 'mini',
          generateDiscriminatedUnion: true,
          strict: { body: true, response: true },
        },
      },
    },
    input: {
      target: '../specifications/issue-4226/spec.yaml',
    },
  },
  // A named single schema module in split mode is imported as that file, not
  // as a path inside it (`./model/api.zod.ts/api.zod`).
  'single-schemas-file-named-split': {
    output: {
      target: '../generated/zod/single-schemas-file-named-split/endpoints.ts',
      mode: 'split',
      client: 'fetch',
      schemas: {
        path: '../generated/zod/single-schemas-file-named-split/model/api.zod.ts',
        type: 'zod',
        mode: 'single',
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // A tuple property reached through an `allOf: [$ref]` wrapper with a sibling
  // object default: the default must stay inline, or TS widens the tuple to
  // `0[]` and `.default(...)` no longer type-checks (#4255).
  'issue-4255': {
    output: {
      target: '../generated/zod/issue-4255/client.ts',
      mode: 'single',
      client: 'fetch',
      schemas: {
        path: '../generated/zod/issue-4255/schemas.zod.ts',
        type: 'zod',
        mode: 'single',
      },
      clean: true,
      formatter: 'prettier',
      override: {
        zod: { generateReusableSchemas: true },
      },
    },
    input: {
      target: '../specifications/issue-4255.yaml',
    },
  },
  'model-type-checks': modelTypeChecksProject('model-type-checks'),
  'model-type-checks-models': {
    output: {
      target: '../generated/zod/model-type-checks-models/endpoints.ts',
      schemas: MODELS,
      client: 'fetch' as const,
      clean: true,
      formatter: 'prettier' as const,
    },
    input: { target: '../specifications/zod-model-type-checks.yaml' },
  },
  'model-type-checks-tags-split': modelTypeChecksProject(
    'model-type-checks-tags-split',
    { mode: 'tags-split' },
  ),
  'model-type-checks-mini': modelTypeChecksProject('model-type-checks-mini', {
    variant: 'mini',
  }),
  // For a project with `exactOptionalPropertyTypes`.
  'model-type-checks-exact-optional': modelTypeChecksProject(
    'model-type-checks-exact-optional',
    { exactOptional: true },
  ),
  'model-type-checks-options': modelTypeChecksProject(
    'model-type-checks-options',
    {
      input: 'zod-model-type-checks-options',
      models: DOTTED_MODELS,
      useBigInt: true,
      useReadonlyArrays: true,
    },
  ),
  // A file extension of several parts is not the extension of the models.
  'model-type-checks-gen-extension': modelTypeChecksProject(
    'model-type-checks-gen-extension',
    {
      input: 'zod-model-type-checks-options',
      models: DOTTED_MODELS,
      useBigInt: true,
      useReadonlyArrays: true,
      fileExtension: '.gen.ts',
    },
  ),
  'model-type-checks-types-extension': modelTypeChecksProject(
    'model-type-checks-types-extension',
    {
      input: 'zod-model-type-checks-options',
      models: DOTTED_MODELS,
      useBigInt: true,
      useReadonlyArrays: true,
      fileExtension: '.types.ts',
    },
  ),
  'model-type-checks-options-models': {
    output: {
      target: '../generated/zod/model-type-checks-options-models/endpoints.ts',
      schemas: DOTTED_MODELS,
      client: 'fetch' as const,
      clean: true,
      formatter: 'prettier' as const,
      override: { useBigInt: true, useReadonlyArrays: true },
    },
    input: { target: '../specifications/zod-model-type-checks-options.yaml' },
  },
});
