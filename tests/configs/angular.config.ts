import { defineConfig } from 'orval';

// `useDatesTransform` in a mode that splits the output across files. The
// `encode` import path is written for the target's directory.
const datesTransformMode = (
  mode: 'split' | 'tags' | 'tags-split',
  retrievalClient: 'httpResource' | 'both',
) => {
  const name = `dates-transform-${mode}-${retrievalClient === 'both' ? 'both' : 'http-resource'}`;
  return {
    output: {
      mode,
      target: `../generated/angular/${name}/endpoints.ts`,
      schemas: `../generated/angular/${name}/model`,
      client: 'angular' as const,
      override: {
        angular: { retrievalClient },
        useDatesTransform: true,
        formatType: {
          'date-time': {
            type: 'Dayjs',
            import: { name: 'Dayjs', importPath: 'dayjs' },
            decode: 'dayjs',
            decodeImport: { name: 'dayjs', importPath: 'dayjs', default: true },
            encode: 'encodeDayjs',
            encodeImport: {
              name: 'encodeDayjs',
              importPath: '../../../mutators/dayjs-encode',
            },
          },
        },
      },
      clean: true,
      formatter: 'prettier' as const,
    },
    input: {
      target: '../specifications/angular-dates-transform-tags.yaml',
    },
  };
};

// A `paramsSerializer` gets the query values as they are. `email` maps to a type
// without `encode`.
const paramsSerializerValues = (name: string, override: object) => ({
  output: {
    target: `../generated/angular/${name}/endpoints.ts`,
    schemas: `../generated/angular/${name}/model`,
    client: 'angular' as const,
    override: {
      useDates: true,
      formatType: {
        'date-time': {
          type: 'Map<string, string>',
          encode: '(value) => JSON.stringify([...value])',
        },
        email: { type: 'Set<string>' },
      },
      paramsSerializer: {
        path: '../mutators/params-serializer.ts',
        name: 'customParamsSerializer',
      },
      ...override,
    },
    clean: true,
    formatter: 'prettier' as const,
  },
  input: {
    target: '../specifications/angular-params-serializer.yaml',
  },
});

export default defineConfig({
  logLevel: 'error',
  petstore: {
    output: {
      target: '../generated/angular/petstore/endpoints.ts',
      schemas: '../generated/angular/petstore/model',
      client: 'angular',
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
  formatType: {
    output: {
      target: '../generated/angular/format-type/endpoints.ts',
      schemas: '../generated/angular/format-type/model',
      client: 'angular',
      override: {
        formatType: {
          'date-time': {
            type: 'Dayjs',
            import: { name: 'Dayjs', importPath: 'dayjs' },
            encode: '(value) => value.toISOString()',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/date-type.yaml',
    },
  },
  // An idle input is typed `T | undefined`, which `encodeDayjs` rejects.
  formatTypeMultiContent: {
    output: {
      target: '../generated/angular/format-type-multi-content/endpoints.ts',
      schemas: '../generated/angular/format-type-multi-content/model',
      client: 'angular',
      override: {
        angular: { retrievalClient: 'httpResource' },
        useDatesTransform: true,
        formatType: {
          'date-time': {
            type: 'Dayjs',
            import: { name: 'Dayjs', importPath: 'dayjs' },
            decode: 'dayjs',
            decodeImport: { name: 'dayjs', importPath: 'dayjs', default: true },
            encode: 'encodeDayjs',
            encodeImport: {
              name: 'encodeDayjs',
              importPath: '../../../mutators/dayjs-encode',
            },
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/angular-multi-content-format-type.yaml',
    },
  },
  // `date` converts to `Date`, the mapped `date-time` through `formatType`.
  datesTransform: {
    output: {
      target: '../generated/angular/dates-transform/endpoints.ts',
      schemas: '../generated/angular/dates-transform/model',
      client: 'angular',
      override: {
        useDatesTransform: true,
        formatType: {
          'date-time': {
            type: 'Temporal.Instant',
            decode: 'Temporal.Instant.from',
            encode: 'String',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/date-type.yaml',
    },
  },
  datesTransformHttpResource: {
    output: {
      target: '../generated/angular/dates-transform-http-resource/endpoints.ts',
      schemas: '../generated/angular/dates-transform-http-resource/model',
      client: 'angular',
      override: {
        angular: { retrievalClient: 'httpResource' },
        useDatesTransform: true,
        formatType: {
          'date-time': {
            type: 'Temporal.Instant',
            decode: 'Temporal.Instant.from',
            encode: 'String',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/date-type.yaml',
    },
  },
  // The Zod schemas decode the mapped `date-time` themselves; `date` converts
  // to `Date` before `zod.date()` validates it.
  datesTransformZod: {
    output: {
      target: '../generated/angular/dates-transform-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/dates-transform-zod/model',
      },
      client: 'angular',
      override: {
        angular: { retrievalClient: 'both', runtimeValidation: true },
        useDatesTransform: true,
        formatType: {
          'date-time': {
            type: 'Temporal.Instant',
            decode: 'Temporal.Instant.from',
            encode: 'String',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/date-type.yaml',
    },
  },
  datesTransformSplitHttpResource: datesTransformMode('split', 'httpResource'),
  datesTransformSplitBoth: datesTransformMode('split', 'both'),
  datesTransformTagsHttpResource: datesTransformMode('tags', 'httpResource'),
  datesTransformTagsBoth: datesTransformMode('tags', 'both'),
  datesTransformTagsSplitHttpResource: datesTransformMode(
    'tags-split',
    'httpResource',
  ),
  datesTransformTagsSplitBoth: datesTransformMode('tags-split', 'both'),
  formatTypeZodCodec: {
    output: {
      target: '../generated/angular/format-type-zod-codec/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/format-type-zod-codec/model',
      },
      client: 'angular',
      override: {
        angular: {
          runtimeValidation: { requestBodies: true, standardSchema: true },
        },
        formatType: {
          'date-time': {
            type: 'Dayjs',
            import: { name: 'Dayjs', importPath: 'dayjs' },
            zod: {
              codec: 'isoDatetimeCodec',
              codecImport: {
                name: 'isoDatetimeCodec',
                importPath: '../../../../mutators/zod-codec',
              },
            },
            encode: '(value) => value.toISOString()',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/date-type.yaml',
    },
  },
  zodSchemaResponse: {
    output: {
      target: '../generated/angular/zod-schema-response/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/zod-schema-response/model',
      },
      mock: true,
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  tagsSplit: {
    output: {
      target: '../generated/angular/tags-split/endpoints.ts',
      schemas: '../generated/angular/tags-split/model',
      client: 'angular',
      mode: 'tags-split',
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
  split: {
    output: {
      target: '../generated/angular/split/endpoints.ts',
      schemas: '../generated/angular/split/model',
      client: 'angular',
      mode: 'split',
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
  tags: {
    output: {
      target: '../generated/angular/tags/endpoints.ts',
      schemas: '../generated/angular/tags/model',
      client: 'angular',
      mode: 'tags',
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
  customClient: {
    output: {
      target: '../generated/angular/custom-client/endpoints.ts',
      schemas: '../generated/angular/custom-client/model',
      client: 'angular',
      mock: true,
      override: {
        mutator: '../mutators/custom-client-angular.ts',
      },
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
  namedParameters: {
    output: {
      target: '../generated/angular/named-parameters/endpoints.ts',
      schemas: '../generated/angular/named-parameters/model',
      client: 'angular',
      override: {
        useNamedParameters: true,
      },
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
  httpResourceZod: {
    output: {
      target: '../generated/angular/http-resource-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-resource-zod/model',
      },
      mock: true,
      client: 'angular',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  httpResourceTags: {
    output: {
      target: '../generated/angular/http-resource-tags/endpoints.ts',
      schemas: '../generated/angular/http-resource-tags/model',
      client: 'angular',
      mode: 'tags',
      mock: false,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  httpResourceZodDisabled: {
    output: {
      target: '../generated/angular/http-resource-zod-disabled/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-resource-zod-disabled/model',
      },
      mock: true,
      client: 'angular',
      override: {
        angular: {
          retrievalClient: 'httpResource',
          runtimeValidation: false,
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  httpResourceZodOutputRef: {
    output: {
      target: '../generated/angular/http-resource-zod-output-ref/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-resource-zod-output-ref/model',
      },
      mock: true,
      client: 'angular',
      override: {
        angular: {
          retrievalClient: 'both',
          runtimeValidation: true,
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // JSON request bodies parsed before transport, under the `both` strategy
  // (#4145). `samples/angular-app` covers `throw` with `retrievalClient: 'both'`.
  zodRequestBodies: {
    output: {
      target: '../generated/angular/zod-request-bodies/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/zod-request-bodies/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          runtimeValidation: { strategy: 'both', requestBodies: true },
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // A body schema with readOnly properties is typed `NonReadonly<Pet>` under
  // the default `preserveReadonlyRequestBodies: 'strip'`, which still has to
  // resolve to `Pet` for parsing (#4145).
  zodRequestBodiesReadonly: {
    output: {
      target: '../generated/angular/zod-request-bodies-readonly/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/zod-request-bodies-readonly/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          runtimeValidation: { requestBodies: true },
        },
      },
    },
    input: {
      target: '../specifications/angular-zod-readonly-body.yaml',
    },
  },
  // An inline `type: array` response is the definition `Item[]`, which never
  // matches the import name `Item`, so runtime validation used to skip it while
  // a named array component validated normally (#3718). `retrievalClient: 'both'`
  // covers the HttpClient and httpResource surfaces from one fixture.
  zodInlineArrayValidation: {
    output: {
      target: '../generated/angular/zod-inline-array/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/zod-inline-array/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'both',
          runtimeValidation: true,
        },
      },
    },
    input: {
      target: '../specifications/angular-zod-inline-array.yaml',
    },
  },
  // Same spec with validation off — pins that the array path is untouched then.
  zodInlineArrayValidationDisabled: {
    output: {
      target: '../generated/angular/zod-inline-array-disabled/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/zod-inline-array-disabled/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'both',
          runtimeValidation: false,
        },
      },
    },
    input: {
      target: '../specifications/angular-zod-inline-array.yaml',
    },
  },
  httpResourceBothTagsSplit: {
    output: {
      target: '../generated/angular/http-resource-both-tags-split/endpoints.ts',
      schemas: '../generated/angular/http-resource-both-tags-split/model',
      client: 'angular',
      mode: 'tags-split',
      mock: false,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'both',
        },
      },
    },
    input: {
      target: '../specifications/angular-http-resource-both.yaml',
    },
  },
  // `tagsSplitDeduplication` is what makes `tags-split` emit a client barrel.
  // Covers that the per-tag `*.resource.ts` files reach it, and that the
  // boilerplate each of them duplicates is re-exported from one canonical file
  // so the barrel does not trip TS2308.
  httpResourceBothTagsSplitBarrel: {
    output: {
      target:
        '../generated/angular/http-resource-both-tags-split-barrel/endpoints.ts',
      schemas:
        '../generated/angular/http-resource-both-tags-split-barrel/model',
      client: 'angular',
      mode: 'tags-split',
      mock: false,
      clean: true,
      indexFiles: true,
      tagsSplitDeduplication: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'both',
        },
      },
    },
    input: {
      target: '../specifications/angular-http-resource-both.yaml',
    },
  },
  // Two tags that each declare the httpResource helpers. The barrel must
  // re-export them once, or it fails tsc with TS2308.
  httpResourceTagsSplitBarrel: {
    output: {
      target:
        '../generated/angular/http-resource-tags-split-barrel/endpoints.ts',
      schemas: '../generated/angular/http-resource-tags-split-barrel/model',
      client: 'angular',
      mode: 'tags-split',
      mock: false,
      clean: true,
      indexFiles: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/angular-http-resource-both.yaml',
    },
  },
  issue3624: {
    output: {
      target: '../generated/angular/issue-3624/petstore.client.ts',
      schemas: {
        path: '../generated/angular/issue-3624/petstore.schemas',
      },
      mode: 'split',
      client: 'angular',
      mock: false,
      clean: true,
      indexFiles: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  multiContentQueryParams: {
    output: {
      target: '../generated/angular/multi-content-query-params/endpoints.ts',
      schemas: '../generated/angular/multi-content-query-params/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/angular-multi-content-query-params.yaml',
    },
  },
  httpResourceMultiContent: {
    output: {
      target: '../generated/angular/http-resource-multi-content/endpoints.ts',
      schemas: '../generated/angular/http-resource-multi-content/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/angular-multi-content-query-params.yaml',
    },
  },
  httpResourceMultiContentMutator: {
    output: {
      target:
        '../generated/angular/http-resource-multi-content-mutator/endpoints.ts',
      schemas: '../generated/angular/http-resource-multi-content-mutator/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
        mutator: {
          path: '../mutators/custom-http-resource-request.ts',
          name: 'addTenant',
        },
        operations: {
          confirmReservation: {
            angular: { retrievalClient: 'httpResource' },
          },
        },
      },
    },
    input: {
      target: '../specifications/angular-multi-content-query-params.yaml',
    },
  },
  // The service and the `httpResource` functions each have a mutator (#4970).
  httpResourceMutatorBoth: {
    output: {
      target: '../generated/angular/http-resource-mutator-both/endpoints.ts',
      schemas: '../generated/angular/http-resource-mutator-both/model',
      client: 'angular',
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'both',
          httpResource: {
            mutator: {
              path: '../mutators/custom-http-resource-request.ts',
              name: 'addTenant',
            },
          },
        },
        mutator: '../mutators/custom-client-angular.ts',
      },
    },
    input: {
      target: '../specifications/angular-http-resource-both.yaml',
    },
  },
  // One file imports two mutators with the same name (#4970).
  httpResourceMutatorSameName: {
    output: {
      target:
        '../generated/angular/http-resource-mutator-same-name/endpoints.ts',
      schemas: '../generated/angular/http-resource-mutator-same-name/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
          httpResource: {
            mutator: {
              path: '../mutators/custom-http-resource-request.ts',
              name: 'addTenant',
            },
          },
        },
        mutator: {
          path: '../mutators/custom-client-angular.ts',
          name: 'addTenant',
          default: true,
        },
      },
    },
    input: {
      target: '../specifications/angular-http-resource-both.yaml',
    },
  },
  uppercaseMediaTypes: {
    output: {
      target: '../generated/angular/uppercase-media-types/endpoints.ts',
      schemas: '../generated/angular/uppercase-media-types/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/angular-uppercase-media-types.yaml',
    },
  },
  httpResourceUppercaseMediaTypes: {
    output: {
      target:
        '../generated/angular/http-resource-uppercase-media-types/endpoints.ts',
      schemas: '../generated/angular/http-resource-uppercase-media-types/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/angular-uppercase-media-types.yaml',
    },
  },
  // Non-JSON media types declared with uppercase letters (#4369).
  uppercaseNonJsonMediaTypes: {
    output: {
      target:
        '../generated/angular/uppercase-non-json-media-types/endpoints.ts',
      schemas: '../generated/angular/uppercase-non-json-media-types/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/uppercase-media-types.yaml',
    },
  },
  httpResourceUppercaseNonJsonMediaTypes: {
    output: {
      target:
        '../generated/angular/http-resource-uppercase-non-json-media-types/endpoints.ts',
      schemas:
        '../generated/angular/http-resource-uppercase-non-json-media-types/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/uppercase-media-types.yaml',
    },
  },
  httpResourceUppercaseNonJsonMediaTypesZod: {
    output: {
      target:
        '../generated/angular/http-resource-uppercase-non-json-media-types-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-resource-uppercase-non-json-media-types-zod/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
          runtimeValidation: true,
        },
      },
    },
    input: {
      target: '../specifications/uppercase-media-types.yaml',
    },
  },
  httpResourceMultiContentDispatch: {
    output: {
      target:
        '../generated/angular/http-resource-multi-content-dispatch/endpoints.ts',
      schemas:
        '../generated/angular/http-resource-multi-content-dispatch/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/angular-multi-content-dispatch.yaml',
    },
  },
  // Runtime validation parses only the JSON branches, so their schemas must
  // be imported even next to binary or text types.
  httpResourceMultiContentDispatchZod: {
    output: {
      target:
        '../generated/angular/http-resource-multi-content-dispatch-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-resource-multi-content-dispatch-zod/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
          runtimeValidation: true,
        },
      },
    },
    input: {
      target: '../specifications/angular-multi-content-dispatch.yaml',
    },
  },
  // The same dispatch through `HttpClient`, whose JSON branch parses with
  // the schema it names.
  httpClientMultiContentDispatchZod: {
    output: {
      target:
        '../generated/angular/http-client-multi-content-dispatch-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-client-multi-content-dispatch-zod/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          runtimeValidation: true,
        },
      },
    },
    input: {
      target: '../specifications/angular-multi-content-dispatch.yaml',
    },
  },
  // JSON media types with different schemas, and a schema named `Error`.
  httpResourceMultiContentParseZod: {
    output: {
      target:
        '../generated/angular/http-resource-multi-content-parse-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-resource-multi-content-parse-zod/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
          runtimeValidation: true,
        },
      },
    },
    input: {
      target: '../specifications/angular-multi-content-parse.yaml',
    },
  },
  // `useDatesTransform` converts the JSON branches, each with its own type.
  httpResourceMultiContentDates: {
    output: {
      target:
        '../generated/angular/http-resource-multi-content-dates/endpoints.ts',
      schemas: '../generated/angular/http-resource-multi-content-dates/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: { retrievalClient: 'httpResource' },
        useDates: true,
        useDatesTransform: true,
      },
    },
    input: {
      target: '../specifications/angular-multi-content-parse.yaml',
    },
  },
  httpResourceMultiContentDatesBoth: {
    output: {
      mode: 'tags-split',
      target:
        '../generated/angular/http-resource-multi-content-dates-both/endpoints.ts',
      schemas:
        '../generated/angular/http-resource-multi-content-dates-both/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: { retrievalClient: 'both' },
        useDates: true,
        useDatesTransform: true,
      },
    },
    input: {
      target: '../specifications/angular-multi-content-parse.yaml',
    },
  },
  httpResourceMultiContentDatesZod: {
    output: {
      mode: 'split',
      target:
        '../generated/angular/http-resource-multi-content-dates-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-resource-multi-content-dates-zod/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: { retrievalClient: 'httpResource', runtimeValidation: true },
        useDates: true,
        useDatesTransform: true,
      },
    },
    input: {
      target: '../specifications/angular-multi-content-parse.yaml',
    },
  },
  // A schema named like the alias of `Error`, and media types whose parameters
  // must not decide the branch.
  httpResourceMultiContentNames: {
    output: {
      target:
        '../generated/angular/http-resource-multi-content-names/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/http-resource-multi-content-names/model',
      },
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: { retrievalClient: 'httpResource', runtimeValidation: true },
        useDates: true,
        useDatesTransform: true,
      },
    },
    input: {
      target: '../specifications/angular-multi-content-names.yaml',
    },
  },
  issue3103: {
    output: {
      target: '../generated/angular/issue-3103/endpoints.ts',
      schemas: '../generated/angular/issue-3103/model',
      client: 'angular',
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3103.yaml',
    },
  },
  issue3634: {
    output: {
      target: '../generated/angular/issue-3634/endpoints.ts',
      schemas: '../generated/angular/issue-3634/model',
      client: 'angular',
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3634.yaml',
    },
  },
  issue3326: {
    output: {
      target: '../generated/angular/issue-3326/endpoints.ts',
      schemas: '../generated/angular/issue-3326/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3326.yaml',
    },
  },
  issue3326Filter: {
    output: {
      target: '../generated/angular/issue-3326-filter/endpoints.ts',
      schemas: '../generated/angular/issue-3326-filter/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        paramsFilter: {
          path: '../mutators/params-filter.ts',
          name: 'flattenParamsFilter',
        },
      },
    },
    input: {
      target: '../specifications/issue-3326.yaml',
    },
  },
  issue3326Serializer: {
    output: {
      target: '../generated/angular/issue-3326-serializer/endpoints.ts',
      schemas: '../generated/angular/issue-3326-serializer/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        paramsSerializer: {
          path: '../mutators/params-serializer.ts',
          name: 'customParamsSerializer',
        },
      },
    },
    input: {
      target: '../specifications/issue-3326.yaml',
    },
  },
  issue3705: {
    output: {
      target: '../generated/angular/issue-3705/endpoints.ts',
      schemas: '../generated/angular/issue-3705/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3705.yaml',
    },
  },
  issue3705HttpResource: {
    output: {
      target: '../generated/angular/issue-3705-http-resource/endpoints.ts',
      schemas: '../generated/angular/issue-3705-http-resource/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/issue-3705.yaml',
    },
  },
  issue3705Legacy: {
    output: {
      target: '../generated/angular/issue-3705-legacy/endpoints.ts',
      schemas: '../generated/angular/issue-3705-legacy/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          queryObjectSerialization: 'legacy',
        },
      },
    },
    input: {
      target: '../specifications/issue-3705.yaml',
    },
  },
  issue3705Serializer: {
    output: {
      target: '../generated/angular/issue-3705-serializer/endpoints.ts',
      schemas: '../generated/angular/issue-3705-serializer/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        paramsSerializer: {
          path: '../mutators/params-serializer.ts',
          name: 'customParamsSerializer',
        },
      },
    },
    input: {
      target: '../specifications/issue-3705.yaml',
    },
  },
  jsonQueryParams: {
    output: {
      target: '../generated/angular/json-query-params/endpoints.ts',
      schemas: '../generated/angular/json-query-params/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/json-query-params.yaml',
    },
  },
  jsonQueryParamsHttpResource: {
    output: {
      target:
        '../generated/angular/json-query-params-http-resource/endpoints.ts',
      schemas: '../generated/angular/json-query-params-http-resource/model',
      client: 'angular',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/json-query-params.yaml',
    },
  },
  bigintRequests: {
    output: {
      target: '../generated/angular/bigint-requests/endpoints.ts',
      schemas: '../generated/angular/bigint-requests/model',
      client: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        useBigInt: true,
        requestOptions: { headers: { 'X-Static': 'yes' } },
        angular: { retrievalClient: 'both' },
        operations: {
          exportTypedItems: { angular: { observeMode: 'separate' } },
        },
      },
    },
    input: {
      target: '../specifications/bigint-requests.yaml',
    },
  },
  bigintRequestsWithoutOptions: {
    output: {
      target:
        '../generated/angular/bigint-requests-without-options/endpoints.ts',
      schemas: '../generated/angular/bigint-requests-without-options/model',
      client: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        useBigInt: true,
        requestOptions: false,
        angular: { observeMode: 'body' },
      },
    },
    input: {
      target: '../specifications/bigint-requests.yaml',
    },
  },
  issue3712: {
    output: {
      target: '../generated/angular/issue-3712/endpoints.ts',
      schemas: '../generated/angular/issue-3712/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3712.yaml',
    },
  },
  issue3712HttpResource: {
    output: {
      target: '../generated/angular/issue-3712-http-resource/endpoints.ts',
      schemas: '../generated/angular/issue-3712-http-resource/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/issue-3712.yaml',
    },
  },
  issue3712Serializer: {
    output: {
      target: '../generated/angular/issue-3712-serializer/endpoints.ts',
      schemas: '../generated/angular/issue-3712-serializer/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        paramsSerializer: {
          path: '../mutators/params-serializer.ts',
          name: 'customParamsSerializer',
        },
      },
    },
    input: {
      target: '../specifications/issue-3712.yaml',
    },
  },
  paramsSerializerValues: paramsSerializerValues(
    'params-serializer-values',
    {},
  ),
  paramsSerializerValuesWithoutOptions: paramsSerializerValues(
    'params-serializer-values-without-options',
    { useBigInt: true, requestOptions: false },
  ),
  urlEncodeParameters: {
    output: {
      target: '../generated/angular/url-encode-parameters/endpoints.ts',
      schemas: '../generated/angular/url-encode-parameters/model',
      client: 'angular',
      mock: true,
      urlEncodeParameters: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  urlEncodeParametersHttpResource: {
    output: {
      target:
        '../generated/angular/url-encode-parameters-http-resource/endpoints.ts',
      schemas: '../generated/angular/url-encode-parameters-http-resource/model',
      client: 'angular',
      mock: false,
      urlEncodeParameters: true,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  baseUrlToken: {
    output: {
      target: '../generated/angular/base-url-token/endpoints.ts',
      schemas: '../generated/angular/base-url-token/model',
      client: 'angular',
      mock: false,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          baseUrl: { apiId: 'petstore-api' },
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  baseUrlTokenHttpResource: {
    output: {
      target: '../generated/angular/base-url-token-http-resource/endpoints.ts',
      schemas: '../generated/angular/base-url-token-http-resource/model',
      client: 'angular',
      mock: false,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
          baseUrl: { apiId: 'petstore-api' },
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  baseUrlTokenBoth: {
    output: {
      target: '../generated/angular/base-url-token-both/endpoints.ts',
      schemas: '../generated/angular/base-url-token-both/model',
      client: 'angular',
      mode: 'tags-split',
      mock: false,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'both',
          baseUrl: { apiId: 'petstore-api' },
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  baseUrlTokenZod: {
    output: {
      target: '../generated/angular/base-url-token-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/angular/base-url-token-zod/model',
      },
      client: 'angular',
      mock: false,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          runtimeValidation: true,
          baseUrl: { apiId: 'petstore-api' },
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  httpResourceHeaders: {
    output: {
      target: '../generated/angular/http-resource-headers/endpoints.ts',
      schemas: '../generated/angular/http-resource-headers/model',
      client: 'angular',
      headers: true,
      mock: false,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  httpResourceRequestExtensionMultiContent: {
    output: {
      target:
        '../generated/angular/http-resource-request-extension-multi-content/endpoints.ts',
      schemas:
        '../generated/angular/http-resource-request-extension-multi-content/model',
      client: 'angular',
      headers: true,
      mock: false,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/angular-http-resource-request-extension.yaml',
    },
  },
  typedHeaderParameters: {
    output: {
      target: '../generated/angular/typed-header-parameters/endpoints.ts',
      schemas: '../generated/angular/typed-header-parameters/model',
      client: 'angular',
      headers: true,
      mock: false,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/typed-header-parameters.yaml',
    },
  },
  queryMethod: {
    output: {
      target: '../generated/angular/query-method/endpoints.ts',
      schemas: '../generated/angular/query-method/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/query-method.yaml',
    },
  },
  queryMethodSeparate: {
    output: {
      target: '../generated/angular/query-method-separate/endpoints.ts',
      schemas: '../generated/angular/query-method-separate/model',
      client: 'angular',
      override: {
        angular: { observeMode: 'separate' },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/query-method.yaml',
    },
  },
  // Path param types and defaults that contain `=` (#4917).
  httpResourcePathEnumEquals: {
    output: {
      target:
        '../generated/angular/http-resource-path-enum-equals/endpoints.ts',
      schemas: '../generated/angular/http-resource-path-enum-equals/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
      },
    },
    input: {
      target: '../specifications/angular-http-resource-path-enum-equals.yaml',
    },
  },
  // Static request options on the service and on the resources (#4914).
  // `observe` and `reportUploadProgress` only exist on the service.
  requestOptionsBoth: {
    output: {
      target: '../generated/angular/request-options-both/endpoints.ts',
      schemas: '../generated/angular/request-options-both/model',
      client: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'both',
        },
        requestOptions: {
          withCredentials: true,
          timeout: 5000,
          headers: { 'x-tenant': 'static', 'X-App': 'orval' },
          observe: 'response',
          reportUploadProgress: false,
        },
        tags: {
          reports: { requestOptions: { timeout: 60_000 } },
        },
        operations: {
          getHealth: { requestOptions: false },
        },
      },
    },
    input: {
      target: '../specifications/angular-request-options.yaml',
    },
  },
  requestOptionsHttpResource: {
    output: {
      target: '../generated/angular/request-options-http-resource/endpoints.ts',
      schemas: '../generated/angular/request-options-http-resource/model',
      client: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
        operations: {
          getItemReport: {
            mutator: {
              path: '../mutators/custom-http-resource-request.ts',
              name: 'addTenant',
            },
          },
          listReports: {
            mutator: {
              path: '../mutators/custom-http-resource-request.ts',
              name: 'addTenant',
            },
          },
        },
        requestOptions: {
          headers: { 'x-tenant': 'static', 'X-App': 'orval' },
          reportProgress: true,
          keepalive: true,
          cache: 'no-store',
          credentials: 'include',
          priority: 'high',
          mode: 'cors',
          redirect: 'follow',
          referrer: 'about:client',
          referrerPolicy: 'no-referrer',
          integrity: 'sha256-orval',
          transferCache: { includeHeaders: ['etag'] },
        },
      },
    },
    input: {
      target: '../specifications/angular-request-options.yaml',
    },
  },
  // A method with several response media types sends what the single-content
  // method sends, and the chosen `Accept` (#4968).
  multiContentRequestOptions: {
    output: {
      target: '../generated/angular/multi-content-request-options/endpoints.ts',
      schemas: '../generated/angular/multi-content-request-options/model',
      client: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        angular: { retrievalClient: 'both' },
        requestOptions: { withCredentials: true, timeout: 5000 },
        operations: {
          getExport: {
            requestOptions: {
              headers: { 'x-tenant': 'static', 'X-App': 'orval' },
              observe: 'response',
              responseType: 'arraybuffer',
            },
          },
          putReport: { angular: { observeMode: 'body' } },
          deleteReport: { angular: { observeMode: 'separate' } },
          getReport: { requestOptions: { params: { format: 'full' } } },
          getArchive: {
            requestOptions: { params: { format: 'full' } },
            angular: { observeMode: 'overloads' },
          },
          getPublicReport: { requestOptions: false },
        },
      },
    },
    input: {
      target: '../specifications/angular-multi-content-request-options.yaml',
    },
  },
  // Schemas named `Promise`, `Record` and `Blob` next to the built-ins (#5001).
  schemasNamedLikeGlobals: {
    output: {
      target: '../generated/angular/schemas-named-like-globals/endpoints.ts',
      schemas: '../generated/angular/schemas-named-like-globals/model',
      client: 'angular',
      override: { angular: { retrievalClient: 'both' } },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/schemas-named-like-globals.yaml',
    },
  },
});
