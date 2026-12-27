import { faker } from '@faker-js/faker';
import { defineConfig } from 'orval';

export default defineConfig({
  logLevel: 'error',
  emptyCombiners: {
    output: {
      target: '../generated/mock/empty-combiners/endpoints.ts',
      mock: {
        generators: [{ type: 'faker' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/all-of-without-type.yaml',
    },
  },
  petstore: {
    output: {
      target: '../generated/mock/petstore/endpoints.ts',
      schemas: '../generated/mock/petstore/model',
      client: 'axios',
      mock: true,
      override: {
        mock: {
          properties: {
            name: 'jon',
          },
          format: {
            email: () => faker.internet.email(),
          },
          required: true,
          delay: 500,
          arrayMin: 3,
          arrayMax: 5,
          stringMin: 10,
          stringMax: 30,
          numberMin: 0,
          numberMax: 100,
          useExamples: true,
          baseUrl: 'https://petstore.swagger.io/v1',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  endpointsNamedDelay: {
    output: {
      schemas: '../generated/mock/endpoints-named-delay/model',
      target: '../generated/mock/endpoints-named-delay/endpoints.ts',
      mock: {
        generators: [{ type: 'msw', delay: false }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/endpoints-named-delay.yaml',
    },
  },
  petstoreEachHttpStatus: {
    output: {
      target: '../generated/mock/petstore-each-http-status/endpoints.ts',
      schemas: '../generated/mock/petstore-each-http-status/model',
      client: 'axios',
      mock: true,
      override: {
        mock: {
          generateEachHttpStatus: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/default-status.yaml',
    },
  },
  petstoreCustomMockBuilder: {
    output: {
      target: '../generated/mock/petstore-custom-mock-builder/endpoints.ts',
      schemas: '../generated/mock/petstore-custom-mock-builder/model',
      client: 'axios',
      mock: (verbOptions) => {
        const handlerName = `${verbOptions.operationId}MockHandler`;

        return {
          imports: [],
          implementation: {
            function: '',
            handlerName: handlerName,
            handler: `const ${handlerName} = () => { return { data: { id: 1, name: "myName" } } }\n`,
          },
        };
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Regression for https://github.com/orval-labs/orval/issues/3554:
  // a function-form mock generator (ClientMockBuilder) used to be
  // silently dropped in `split` mode. It must now be treated as MSW.
  petstoreCustomMockBuilderSplit: {
    output: {
      target:
        '../generated/mock/petstore-custom-mock-builder-split/endpoints.ts',
      schemas: '../generated/mock/petstore-custom-mock-builder-split/model',
      mode: 'split',
      client: 'axios',
      mock: (verbOptions) => {
        const handlerName = `${verbOptions.operationId}MockHandler`;

        return {
          imports: [],
          implementation: {
            function: '',
            handlerName: handlerName,
            handler: `const ${handlerName} = () => { return { data: { id: 1, name: "myName" } } }\n`,
          },
        };
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Regression for https://github.com/orval-labs/orval/issues/3554:
  // a function-form mock generator (ClientMockBuilder) used to throw
  // in `tags-split` mode. The throw was removed but never replaced with
  // generation — this config verifies the throw is gone and the file is
  // written.
  petstoreCustomMockBuilderTagsSplit: {
    output: {
      target:
        '../generated/mock/petstore-custom-mock-builder-tags-split/endpoints.ts',
      schemas:
        '../generated/mock/petstore-custom-mock-builder-tags-split/model',
      mode: 'tags-split',
      client: 'axios',
      mock: (verbOptions) => {
        const handlerName = `${verbOptions.operationId}MockHandler`;

        return {
          imports: [],
          implementation: {
            function: '',
            handlerName: handlerName,
            handler: `const ${handlerName} = () => { return { data: { id: 1, name: "myName" } } }\n`,
          },
        };
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTagsSplit: {
    output: {
      target: '../generated/mock/petstore-tags-split/endpoints.ts',
      schemas: '../generated/mock/petstore-tags-split/model',
      mock: true,
      mode: 'tags-split',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreSplit: {
    output: {
      target: '../generated/mock/split/endpoints.ts',
      schemas: '../generated/mock/split/model',
      mock: true,
      mode: 'split',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTags: {
    output: {
      target: '../generated/mock/tags/endpoints.ts',
      schemas: '../generated/mock/tags/model',
      mock: true,
      mode: 'tags',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  nullType: {
    output: {
      schemas: '../generated/mock/null-type/model',
      target: '../generated/mock/null-type/endpoints.ts',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/null-type.yaml',
    },
  },
  enumRefs: {
    output: {
      mode: 'tags',
      schemas: '../generated/mock/enumRefs/model',
      target: '../generated/mock/enumRefs/endpoints.ts',
      client: 'axios',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/enum-refs.yaml',
    },
  },
  typelessEnum: {
    input: '../specifications/typelessEnum.yaml',
    output: {
      schemas: '../generated/mock/typelessEnum/schemas',
      target: '../generated/mock/typelessEnum',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
  },
  formats: {
    input: '../specifications/format.yaml',
    output: {
      target: '../generated/mock/formats/endpoints.ts',
      schemas: '../generated/mock/formats/model',
      mock: true,
      override: {
        useDates: true,
        useBigInt: true,
        mock: {
          fractionDigits: 1,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
  },
  useDatesExamples: {
    input: '../specifications/use-dates-examples.yaml',
    output: {
      target: '../generated/mock/use-dates-examples/endpoints.ts',
      schemas: '../generated/mock/use-dates-examples/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: {
        generators: [{ type: 'msw', useExamples: true }],
      },
      override: {
        useDates: true,
        mock: {
          useExamples: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
  },
  formatTypeMock: {
    input: '../specifications/date-type.yaml',
    output: {
      target: '../generated/mock/format-type/endpoints.ts',
      schemas: '../generated/mock/format-type/model',
      mock: true,
      override: {
        formatType: {
          'date-time': {
            type: 'Dayjs',
            import: { name: 'Dayjs', importPath: 'dayjs' },
            mock: 'dayjs(faker.date.past())',
            mockImport: { name: 'dayjs', importPath: 'dayjs', default: true },
            encode: '(value) => value.toISOString()',
          },
          date: {
            type: 'Temporal.PlainDate',
            decode: 'Temporal.PlainDate.from',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
  },
  zodSchemaResponse: {
    output: {
      target: '../generated/mock/zod-schema-response/endpoints.ts',
      schemas: {
        path: '../generated/mock/zod-schema-response/model',
        type: 'zod',
      },
      client: 'axios',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Regression: an allOf member that narrows an inherited enum property to a
  // single literal (without re-listing it in its own `required`) must not be
  // mocked as optional — `required` unions across allOf members, including
  // `$ref`'d bases, so emitting `arrayElement([..., undefined])` breaks
  // assignability to the composed type. Covers both the inline msw path and
  // the faker schema-factory path.
  allofNarrowedEnum: {
    output: {
      target: '../generated/mock/allof-narrowed-enum/endpoints.ts',
      schemas: '../generated/mock/allof-narrowed-enum/model',
      client: 'fetch',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/allof-narrowed-enum.yaml',
    },
  },
  allofSharedBase: {
    output: {
      target: '../generated/mock/allof-shared-base/endpoints.ts',
      schemas: '../generated/mock/allof-shared-base/model',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/allof-shared-base.yaml',
    },
  },
  circular: {
    output: {
      target: '../generated/mock/circular/endpoints.ts',
      schemas: '../generated/mock/circular/model',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/circular.yaml',
    },
  },
  recursiveDiscriminatorAllof: {
    output: {
      target: '../generated/mock/recursive-discriminator-allof/endpoints.ts',
      schemas: '../generated/mock/recursive-discriminator-allof/model',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/recursive-discriminator-allof.yaml',
    },
  },
  discriminatorOneofUnion: {
    output: {
      target: '../generated/mock/discriminator-oneof-union/endpoints.ts',
      schemas: '../generated/mock/discriminator-oneof-union/model',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/discriminator-oneof-union.yaml',
    },
  },
  discriminatorOneofAllof: {
    output: {
      target: '../generated/mock/discriminator-oneof-allof/endpoints.ts',
      schemas: '../generated/mock/discriminator-oneof-allof/model',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/discriminator-oneof-allof.yaml',
    },
  },
  discriminatorOneofAllofInherited: {
    output: {
      target:
        '../generated/mock/discriminator-oneof-allof-inherited/endpoints.ts',
      schemas: '../generated/mock/discriminator-oneof-allof-inherited/model',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/discriminator-oneof-allof-inherited.yaml',
    },
  },
  mswMixedContentUnion: {
    output: {
      target: '../generated/mock/msw-mixed-content-union/endpoints.ts',
      schemas: '../generated/mock/msw-mixed-content-union/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/msw-mixed-content-union.yaml',
    },
  },
  mswMixedContentUnionPreferredJson: {
    output: {
      target:
        '../generated/mock/msw-mixed-content-union-preferred-json/endpoints.ts',
      schemas: '../generated/mock/msw-mixed-content-union-preferred-json/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw', preferredContentType: 'application/json' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/msw-mixed-content-union.yaml',
    },
  },
  mswMixedContentUnionEachHttpStatus: {
    output: {
      target:
        '../generated/mock/msw-mixed-content-union-each-status/endpoints.ts',
      schemas: '../generated/mock/msw-mixed-content-union-each-status/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw', generateEachHttpStatus: true }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/msw-mixed-content-each-status.yaml',
    },
  },
  mockConstraints: {
    output: {
      target: '../generated/mock/mock-constraints/endpoints.ts',
      schemas: '../generated/mock/mock-constraints/model',
      mock: {
        generators: [{ type: 'msw' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/mock-constraints.yaml',
    },
  },
  mswMixedContentUnionVendor: {
    output: {
      target: '../generated/mock/msw-mixed-content-union-vendor/endpoints.ts',
      schemas: '../generated/mock/msw-mixed-content-union-vendor/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/msw-mixed-content-union-vendor.yaml',
    },
  },
  mswProblemDetailsContentType: {
    output: {
      target: '../generated/mock/msw-problem-details-content-type/endpoints.ts',
      schemas: '../generated/mock/msw-problem-details-content-type/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw', generateEachHttpStatus: true }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/msw-problem-details-content-type.yaml',
    },
  },
  issue2327: {
    output: {
      target: '../generated/mock/issue-2327/endpoints.ts',
      schemas: '../generated/mock/issue-2327/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-2327.yaml',
    },
  },
  mixedSuccessStatus: {
    output: {
      target: '../generated/mock/mixed-success-status/endpoints.ts',
      schemas: '../generated/mock/mixed-success-status/model',
      client: 'axios',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/mixed-success-status.yaml',
    },
  },
  enumsInlineTagsSplitNative: {
    output: {
      target: '../generated/mock/enums-inline-tags-split-native/endpoints.ts',
      schemas: '../generated/mock/enums-inline-tags-split-native/model',
      mode: 'tags-split',
      mock: {
        generators: [{ type: 'msw' }],
      },
      override: {
        enumGenerationType: 'enum',
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/enums-inline.yaml',
    },
  },
  mswBinaryMultiContent: {
    output: {
      target: '../generated/mock/msw-binary-multi-content/endpoints.ts',
      schemas: '../generated/mock/msw-binary-multi-content/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/msw-binary-multi-content.yaml',
    },
  },
  petstoreFakerSchemas: {
    output: {
      target: '../generated/mock/petstore-faker-schemas/endpoints.ts',
      schemas: '../generated/mock/petstore-faker-schemas/model',
      client: 'axios',
      mock: {
        generators: [
          { type: 'faker', schemas: true, operationResponses: false },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreFakerSchemasAndOps: {
    output: {
      target: '../generated/mock/petstore-faker-schemas-and-ops/endpoints.ts',
      schemas: '../generated/mock/petstore-faker-schemas-and-ops/model',
      client: 'axios',
      mock: {
        generators: [
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // The faker response factories used to be dropped in the tags-operations
  // modes, leaving only the msw files.
  fakerSchemasTagsOperationsSplit: {
    output: {
      target:
        '../generated/mock/faker-schemas-tags-operations-split/endpoints.ts',
      schemas: '../generated/mock/faker-schemas-tags-operations-split/model',
      mode: 'tags-operations-split',
      client: 'fetch',
      mock: {
        indexMockFiles: true,
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/faker-array-items-tags-split.yaml',
    },
  },
  stringEnumRefFakerSchemasTagsSplit: {
    output: {
      workspace: '../generated/mock/string-enum-ref-faker-schemas-tags-split/',
      target: './index.ts',
      mode: 'tags-split',
      client: 'react-query',
      mock: {
        generators: [
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/faker-schemas-string-enum-ref.yaml',
    },
  },
  // #3690: with `enumGenerationType: 'union'` a $ref'd string enum is a pure
  // type (no runtime value), so the msw/faker mock must inline the enum values
  // instead of calling `Object.values(EnumName)` (which fails tsc with TS2693).
  unionEnumRefMsw: {
    output: {
      target: '../generated/mock/union-enum-ref-msw/endpoints.ts',
      schemas: '../generated/mock/union-enum-ref-msw/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw' }],
      },
      override: {
        enumGenerationType: 'union',
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/union-enum-ref-mock.yaml',
    },
  },
  issue3200: {
    output: {
      target: '../generated/mock/issue-3200/endpoints.ts',
      schemas: '../generated/mock/issue-3200/model',
      client: 'axios',
      mock: {
        generators: [
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3200.yaml',
    },
  },
  issue2465: {
    output: {
      target: '../generated/mock/issue-2465/endpoints.ts',
      schemas: '../generated/mock/issue-2465/model',
      client: 'fetch',
      mock: true,
      override: {
        mock: {
          properties: {
            firstName: () => faker.person.firstName(),
            lastName: () => faker.person.lastName(),
            email: () => faker.internet.email(),
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-2465.yaml',
    },
  },
  issue3484: {
    output: {
      target: '../generated/mock/issue-3484/endpoints.ts',
      schemas: '../generated/mock/issue-3484/model',
      client: 'fetch',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3484.yaml',
    },
  },
  issue3525: {
    output: {
      target: '../generated/mock/issue-3525/endpoints.ts',
      schemas: '../generated/mock/issue-3525/model',
      client: 'fetch',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3525.yaml',
    },
  },
  issue3525Multi: {
    output: {
      target: '../generated/mock/issue-3525-multi/endpoints.ts',
      schemas: '../generated/mock/issue-3525-multi/model',
      client: 'fetch',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3525-multi.yaml',
    },
  },
  issue3525Oas31: {
    output: {
      target: '../generated/mock/issue-3525-oas31/endpoints.ts',
      schemas: '../generated/mock/issue-3525-oas31/model',
      client: 'fetch',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3525-oas31.yaml',
    },
  },
  issue3525WidgetMock: {
    output: {
      target: '../generated/mock/issue-3525-widget-mock/endpoints.ts',
      schemas: '../generated/mock/issue-3525-widget-mock/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'msw' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3525-widget-mock.yaml',
    },
  },
  issue3525WidgetMockStrict: {
    output: {
      target: '../generated/mock/issue-3525-widget-mock-strict/endpoints.ts',
      schemas: '../generated/mock/issue-3525-widget-mock-strict/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'msw' }],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3525-widget-mock.yaml',
    },
  },
  issue3590: {
    output: {
      target: '../generated/mock/issue-3590/endpoints.ts',
      schemas: '../generated/mock/issue-3590/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'faker', schemas: true, arrayItems: true }],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3590.yaml',
    },
  },
  issue3590WideSchemaImports: {
    output: {
      target: '../generated/mock/issue-3590-wide-schema-imports/endpoints.ts',
      schemas: '../generated/mock/issue-3590-wide-schema-imports/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'faker', schemas: true, arrayItems: true }],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3590-wide-schema-imports.yaml',
    },
  },
  issue3590TagsSplitSchemaImports: {
    output: {
      target:
        '../generated/mock/issue-3590-tags-split-schema-imports/pets/pets.ts',
      schemas: '../generated/mock/issue-3590-tags-split-schema-imports/schemas',
      mode: 'tags-split',
      client: 'fetch',
      mock: {
        generators: [{ type: 'faker', schemas: true, arrayItems: true }],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3590-tags-split-schema-imports.yaml',
    },
  },
  issue3590BinaryResponseImports: {
    output: {
      target:
        '../generated/mock/issue-3590-binary-response-imports/endpoints.ts',
      schemas: '../generated/mock/issue-3590-binary-response-imports/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'faker' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3590-binary-response-imports.yaml',
    },
  },
  issue4062: {
    output: {
      target: '../generated/mock/issue-4062/endpoints.ts',
      schemas: '../generated/mock/issue-4062/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'faker', schemas: true }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-4062.yaml',
    },
  },
  fakerArrayItems: {
    output: {
      target: '../generated/mock/faker-array-items/endpoints.ts',
      schemas: '../generated/mock/faker-array-items/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'faker', arrayItems: true }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/faker-array-items.yaml',
    },
  },
  fakerArrayItemsTagsSplit: {
    output: {
      target: '../generated/mock/faker-array-items-tags-split/endpoints.ts',
      schemas: '../generated/mock/faker-array-items-tags-split/model',
      mode: 'tags-split',
      client: 'axios',
      mock: {
        generators: [{ type: 'faker', arrayItems: true }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/faker-array-items-tags-split.yaml',
    },
  },
  mswArrayItems: {
    output: {
      target: '../generated/mock/msw-array-items/endpoints.ts',
      schemas: '../generated/mock/msw-array-items/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw', arrayItems: true, delay: false }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/msw-array-items.yaml',
    },
  },
  issue3706MswArrayItemAliases: {
    output: {
      target:
        '../generated/mock/issue-3706-msw-array-item-aliases/endpoints.ts',
      schemas: '../generated/mock/issue-3706-msw-array-item-aliases/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'msw', arrayItems: true, delay: false }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3706-msw-unexported-item-aliases.yaml',
    },
  },
  issue3706MswArrayItemAliasesStrict: {
    output: {
      target:
        '../generated/mock/issue-3706-msw-array-item-aliases-strict/endpoints.ts',
      schemas:
        '../generated/mock/issue-3706-msw-array-item-aliases-strict/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'msw', arrayItems: true, delay: false }],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3706-msw-unexported-item-aliases.yaml',
    },
  },
  issue3574StrictMockTagsSplitAngular: {
    output: {
      target:
        '../generated/mock/issue-3574-strict-mock-tags-split/pets/pets.service.ts',
      schemas: '../generated/mock/issue-3574-strict-mock-tags-split/schemas',
      mode: 'tags-split',
      client: 'angular',
      mock: {
        indexMockFiles: true,
        generators: [
          { type: 'msw', delay: 150 },
          { type: 'faker', arrayItems: true },
        ],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3574-strict-mock-tags-split.yaml',
    },
  },
  issue3574StrictMockTagsSplitFetch: {
    output: {
      target:
        '../generated/mock/issue-3574-strict-mock-tags-split-fetch/pets/pets.ts',
      schemas:
        '../generated/mock/issue-3574-strict-mock-tags-split-fetch/schemas',
      mode: 'tags-split',
      client: 'fetch',
      mock: {
        indexMockFiles: true,
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3574-strict-mock-tags-split.yaml',
    },
  },
  issue3574StrictMockTagsSplitMultiFetch: {
    output: {
      target:
        '../generated/mock/issue-3574-strict-mock-tags-split-multi-fetch/store/store.ts',
      schemas:
        '../generated/mock/issue-3574-strict-mock-tags-split-multi-fetch/schemas',
      mode: 'tags-split',
      client: 'fetch',
      mock: {
        indexMockFiles: true,
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      override: {
        mock: {
          required: true,
          nonNullable: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3574-strict-mock-tags-split-multi.yaml',
    },
  },
  // #3342: splitByContentType must give MSW handlers distinct names per
  // content-type variant (e.g. *WithJson / *WithFormData), otherwise the
  // generated mock file fails to compile with duplicate declarations.
  issue3342: {
    output: {
      target: '../generated/mock/issue-3342/endpoints.ts',
      schemas: '../generated/mock/issue-3342/model',
      client: 'react-query',
      mock: true,
      override: {
        splitByContentType: true,
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/split-by-content-type.yaml',
    },
  },
  splitMockPath: {
    output: {
      target: '../generated/mock/split-mock-path/endpoints.ts',
      schemas: '../generated/mock/split-mock-path/model',
      mock: {
        path: '../generated/mock/split-mock-path/mocks',
        generators: [{ type: 'msw' }, { type: 'faker' }],
      },
      mode: 'split',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // `operationResponses: false` on the msw generator: handlers only, no
  // response mock factories. Fallback responses become `undefined`.
  splitMswHandlersOnly: {
    output: {
      target: '../generated/mock/split-msw-handlers-only/endpoints.ts',
      schemas: '../generated/mock/split-msw-handlers-only/model',
      mock: {
        generators: [{ type: 'msw', operationResponses: false }],
      },
      mode: 'split',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  tagsSplitMswHandlersOnly: {
    output: {
      target: '../generated/mock/tags-split-msw-handlers-only/endpoints.ts',
      schemas: '../generated/mock/tags-split-msw-handlers-only/model',
      mock: {
        generators: [{ type: 'msw', operationResponses: false }],
      },
      mode: 'tags-split',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  tagsSplitMockPath: {
    output: {
      target: '../generated/mock/tags-split-mock-path/endpoints.ts',
      schemas: '../generated/mock/tags-split-mock-path/model',
      mock: {
        path: '../generated/mock/tags-split-mock-path/mocks',
        indexMockFiles: true,
        generators: [{ type: 'msw' }, { type: 'faker' }],
      },
      mode: 'tags-split',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  singleMockPath: {
    output: {
      target: '../generated/mock/single-mock-path/endpoints.ts',
      schemas: '../generated/mock/single-mock-path/model',
      mock: {
        path: '../generated/mock/single-mock-path/mocks',
        indexMockFiles: true,
        generators: [{ type: 'msw' }, { type: 'faker' }],
      },
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  tagsMockPath: {
    output: {
      target: '../generated/mock/tags-mock-path/endpoints.ts',
      schemas: '../generated/mock/tags-mock-path/model',
      mock: {
        path: '../generated/mock/tags-mock-path/mocks',
        indexMockFiles: true,
        generators: [{ type: 'msw' }, { type: 'faker' }],
      },
      mode: 'tags',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  tagsSplitPerGeneratorPath: {
    output: {
      target: '../generated/mock/tags-split-per-generator-path/endpoints.ts',
      schemas: '../generated/mock/tags-split-per-generator-path/model',
      mock: {
        indexMockFiles: true,
        generators: [
          {
            type: 'msw',
            path: '../generated/mock/tags-split-per-generator-path/msw',
          },
          {
            type: 'faker',
            path: '../generated/mock/tags-split-per-generator-path/faker',
          },
        ],
      },
      mode: 'tags-split',
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'issue-3505': {
    output: {
      target: '../generated/mock/issue-3505/endpoints.ts',
      schemas: '../generated/mock/issue-3505/model',
      client: 'axios',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3505.yaml',
    },
  },
  issue3656: {
    output: {
      target: '../generated/mock/issue-3656/endpoints.ts',
      schemas: '../generated/mock/issue-3656/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'msw' }],
      },
      override: {
        mock: {
          required: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3656.yaml',
    },
  },
  // Regression for https://github.com/orval-labs/orval/issues/3691:
  // OpenAPI 3.1 tuples (`prefixItems`) must mock each positional element so
  // the generated mock is assignable to the generated `[T0, T1, ...]` type.
  'issue-3691': {
    output: {
      target: '../generated/mock/issue-3691/endpoints.ts',
      schemas: '../generated/mock/issue-3691/model',
      client: 'axios',
      mock: {
        generators: [{ type: 'msw' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3691.yaml',
    },
  },
  // The mocks' view of the typeless parts: a restored `type: 'string'` has to
  // reach the faker binary branch too, not fall back to an empty value (#4157).
  'typeless-content-keywords': {
    output: {
      target: '../generated/mock/typeless-content-keywords/endpoints.ts',
      schemas: '../generated/mock/typeless-content-keywords/model',
      client: 'axios',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/typeless-content-keywords.yaml',
    },
  },
  // A nullable component schema delegated to `get<X>Mock()` has to keep its
  // null branch, and an optional nullable property has to omit with `null`
  // rather than `undefined` — both read `nullable`, which is gone by then (#4141).
  'nullable-binary-parts': {
    output: {
      target: '../generated/mock/nullable-binary-parts/endpoints.ts',
      schemas: '../generated/mock/nullable-binary-parts/model',
      client: 'axios',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/nullable-binary-parts.yaml',
    },
  },
  // A nullable schema with its own `properties` next to an `allOf`/`oneOf`
  // must still produce a mock that parses, with one null branch around it.
  'nullable-composed-own-properties': {
    output: {
      target: '../generated/mock/nullable-composed-own-properties/endpoints.ts',
      schemas: '../generated/mock/nullable-composed-own-properties/model',
      client: 'fetch',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/nullable-composed-own-properties.yaml',
    },
  },
  // A nullable `allOf` member merges as its object shape, and the null branch
  // is added only when every member admits null.
  'all-of-open-and-nullable-members': {
    output: {
      target: '../generated/mock/all-of-open-and-nullable-members/endpoints.ts',
      schemas: '../generated/mock/all-of-open-and-nullable-members/model',
      client: 'fetch',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/all-of-open-and-nullable-members.yaml',
    },
  },
  // `exactOptional` leaves optional keys out instead of setting them to
  // `undefined`; these are typechecked with `exactOptionalPropertyTypes` (#3912).
  'exact-optional-petstore': {
    output: {
      target: '../generated/mock/exact-optional-petstore/endpoints.ts',
      schemas: '../generated/mock/exact-optional-petstore/model',
      client: 'axios',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', schemas: true, operationResponses: true },
        ],
      },
      override: {
        mock: {
          exactOptional: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'exact-optional-allof': {
    output: {
      target: '../generated/mock/exact-optional-allof/endpoints.ts',
      schemas: '../generated/mock/exact-optional-allof/model',
      mock: true,
      override: {
        mock: {
          exactOptional: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/discriminator-oneof-allof-inherited.yaml',
    },
  },
  // A native enum is cast through `Parent['key']`, which on an optional key
  // includes `undefined` unless it is excluded.
  'exact-optional-native-enum': {
    output: {
      target: '../generated/mock/exact-optional-native-enum/endpoints.ts',
      schemas: '../generated/mock/exact-optional-native-enum/model',
      mock: {
        generators: [{ type: 'msw' }],
      },
      override: {
        enumGenerationType: 'enum',
        mock: {
          exactOptional: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/enums-inline.yaml',
    },
  },
  // Schemas whose names only differ in casing must each get their own type
  // and mock (#4233).
  'case-sensitive-schema-names': {
    output: {
      target: '../generated/mock/case-sensitive-schema-names/endpoints.ts',
      schemas: '../generated/mock/case-sensitive-schema-names/model',
      mock: {
        generators: [{ type: 'faker' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/case-sensitive-schema-names.yaml',
    },
  },
  // `schemaFileExtension` names TypeScript schema files, both the implicit
  // `<target>.schemas` file and a schemas directory, and every import follows
  // it, mocks included (#4234).
  'schema-file-extension': {
    output: {
      target: '../generated/mock/schema-file-extension/split/endpoints.ts',
      mode: 'split',
      schemaFileExtension: '.types.ts',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'schema-file-extension-dir': {
    output: {
      target: '../generated/mock/schema-file-extension/tags-split/endpoints.ts',
      schemas: '../generated/mock/schema-file-extension/tags-split/model',
      mode: 'tags-split',
      indexFiles: false,
      schemaFileExtension: '.types.ts',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // `mock.fixtures`: typed fixture maps answered by the faker factories.
  fixturesTagsOperationsSplit: {
    output: {
      target: '../generated/mock/fixtures/tags-operations-split/endpoints.ts',
      schemas: '../generated/mock/fixtures/tags-operations-split/model',
      mode: 'tags-operations-split',
      client: 'fetch',
      baseUrl: '/api',
      mock: {
        indexMockFiles: true,
        fixtures: true,
        generators: [{ type: 'faker' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  fixturesSingle: {
    output: {
      target: '../generated/mock/fixtures/single/endpoints.ts',
      schemas: '../generated/mock/fixtures/single/model',
      mock: {
        path: '../generated/mock/fixtures/single/mocks',
        indexMockFiles: true,
        fixtures: true,
        generators: [{ type: 'msw' }, { type: 'faker' }],
      },
      client: 'axios',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  closedEmptyObjectResponse: {
    output: {
      target: '../generated/mock/closed-empty-object-response/endpoints.ts',
      schemas: '../generated/mock/closed-empty-object-response/model',
      client: 'fetch',
      mock: {
        generators: [{ type: 'msw' }, { type: 'faker' }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/closed-empty-object-response.yaml',
    },
  },
  // Regression for https://github.com/orval-labs/orval/issues/4728:
  // `type: array` + `items: {}` (`unknown[]`) across multiple content types
  // must not emit `arrayElement([undefined, …])`.
  'issue-4728': {
    output: {
      target: '../generated/mock/issue-4728/endpoints.ts',
      schemas: '../generated/mock/issue-4728/model',
      client: 'fetch',
      mock: {
        generators: [
          { type: 'msw' },
          { type: 'faker', operationResponses: true },
        ],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-4728.yaml',
    },
  },
  mswQueryMethod: {
    output: {
      target: '../generated/mock/msw-query-method/endpoints.ts',
      schemas: '../generated/mock/msw-query-method/model',
      client: 'fetch',
      baseUrl: 'http://localhost',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/msw-query-method.yaml',
    },
  },
});
