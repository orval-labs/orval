import { defineConfig } from 'orval';

export default defineConfig({
  logLevel: 'error',
  issue3826: {
    output: {
      target: '../generated/fetch/issue-3826/endpoints.ts',
      schemas: '../generated/fetch/issue-3826/model',
      client: 'fetch',
      clean: true,
    },
    input: {
      target: '../specifications/issue-3826/spec.yaml',
    },
  },
  petstore: {
    output: {
      target: '../generated/fetch/petstore/endpoints.ts',
      schemas: '../generated/fetch/petstore/model',
      mock: true,
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  issue3321: {
    output: {
      target: '../generated/fetch/issue-3321/endpoints.ts',
      schemas: '../generated/fetch/issue-3321/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3321/spec.yaml',
    },
  },
  issue3327: {
    output: {
      target: '../generated/fetch/issue-3327/endpoints.ts',
      schemas: '../generated/fetch/issue-3327/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3327/spec.yaml',
      parserOptions: { externalRefs: { allow: ['*'] } },
      override: {
        transformer: '../transformers/issue-3327-inject-external-ref.js',
      },
    },
  },
  mutator: {
    output: {
      target: '../generated/fetch/mutator/endpoints.ts',
      schemas: '../generated/fetch/mutator/model',
      mock: true,
      client: 'fetch',
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
        fetch: {
          forceSuccessResponse: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  multiArguments: {
    output: {
      target: '../generated/fetch/multi-arguments/endpoints.ts',
      schemas: '../generated/fetch/multi-arguments/model',
      mock: true,
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTagsSplit: {
    output: {
      target: '../generated/fetch/petstore-tags-split/endpoints.ts',
      schemas: '../generated/fetch/petstore-tags-split/model',
      mock: true,
      mode: 'tags-split',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTagsOperationsSplit: {
    output: {
      target: '../generated/fetch/petstore-tags-operations-split/endpoints.ts',
      schemas: '../generated/fetch/petstore-tags-operations-split/model',
      mock: true,
      operationManifest: true,
      mode: 'tags-operations-split',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTagsOperations: {
    output: {
      target: '../generated/fetch/petstore-tags-operations/endpoints.ts',
      schemas: '../generated/fetch/petstore-tags-operations/model',
      mock: true,
      mode: 'tags-operations',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTagsSplitDeduplication: {
    output: {
      target:
        '../generated/fetch/petstore-tags-split-deduplication/endpoints.ts',
      schemas: '../generated/fetch/petstore-tags-split-deduplication/model',
      mode: 'tags-split',
      client: 'fetch',
      indexFiles: true,
      tagsSplitDeduplication: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreSplit: {
    output: {
      target: '../generated/fetch/split/endpoints.ts',
      schemas: '../generated/fetch/split/model',
      mock: true,
      mode: 'split',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTags: {
    output: {
      target: '../generated/fetch/tags/endpoints.ts',
      schemas: '../generated/fetch/tags/model',
      mock: true,
      mode: 'tags',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  includeHttpStatusReturnType: {
    output: {
      target: '../generated/fetch/include-http-status-return-type/endpoints.ts',
      schemas: '../generated/fetch/include-http-status-return-type/model',
      mock: true,
      client: 'fetch',
      override: {
        fetch: {
          includeHttpResponseReturnType: false,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  namedParameters: {
    output: {
      target: '../generated/fetch/named-parameters/endpoints.ts',
      schemas: '../generated/fetch/named-parameters/model',
      client: 'fetch',
      override: {
        useNamedParameters: true,
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Issue: `useNamedParameters` + zod schema output. The client references a
  // named `${Op}PathParameters` type, which must be emitted as a zod schema
  // (with companion `zod.input` type) instead of a plain TS type.
  namedParametersZod: {
    output: {
      target: '../generated/fetch/named-parameters-zod/endpoints.ts',
      schemas: {
        path: '../generated/fetch/named-parameters-zod/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        useNamedParameters: true,
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  headers: {
    output: {
      target: '../generated/fetch/headers/endpoints.ts',
      schemas: '../generated/fetch/headers/model',
      client: 'fetch',
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Header parameters with integer and boolean schemas are typed as number and
  // boolean. The generated getHeaders helper must accept them and send strings.
  typedHeaderParameters: {
    output: {
      target: '../generated/fetch/typed-header-parameters/endpoints.ts',
      schemas: '../generated/fetch/typed-header-parameters/model',
      client: 'fetch',
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/typed-header-parameters.yaml',
    },
  },
  typedHeaderParametersNoRequestOptions: {
    output: {
      target:
        '../generated/fetch/typed-header-parameters-no-request-options/endpoints.ts',
      schemas:
        '../generated/fetch/typed-header-parameters-no-request-options/model',
      client: 'fetch',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        requestOptions: false,
      },
    },
    input: {
      target: '../specifications/typed-header-parameters.yaml',
    },
  },
  typedHeaderParametersBigInt: {
    output: {
      target: '../generated/fetch/typed-header-parameters-bigint/endpoints.ts',
      schemas: '../generated/fetch/typed-header-parameters-bigint/model',
      client: 'fetch',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        useBigInt: true,
      },
    },
    input: {
      target: '../specifications/typed-header-parameters.yaml',
    },
  },
  bigIntJson: {
    output: {
      target: '../generated/fetch/bigint-json/endpoints.ts',
      schemas: '../generated/fetch/bigint-json/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        useBigInt: true,
      },
    },
    input: {
      target: '../specifications/bigint-json.yaml',
    },
  },
  bigIntJsonShared: {
    output: {
      target: '../generated/fetch/bigint-json-shared/endpoints.ts',
      schemas: '../generated/fetch/bigint-json-shared/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        useBigInt: true,
        fetch: {
          runtimeImplementationStyle: 'shared',
        },
      },
    },
    input: {
      target: '../specifications/bigint-json.yaml',
    },
  },
  mixedJsonBinaryBody: {
    output: {
      target: '../generated/fetch/mixed-json-binary-body/endpoints.ts',
      schemas: '../generated/fetch/mixed-json-binary-body/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/mixed-json-binary-body.yaml',
    },
  },
  typedHeaderParametersShared: {
    output: {
      target: '../generated/fetch/typed-header-parameters-shared/endpoints.ts',
      schemas: '../generated/fetch/typed-header-parameters-shared/model',
      client: 'fetch',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          runtimeImplementationStyle: 'shared',
        },
      },
    },
    input: {
      target: '../specifications/typed-header-parameters.yaml',
    },
  },
  // Issue #1879: header parameter referenced via a JSON Pointer `$ref` that
  // targets another path's parameter (`#/paths/~1requestA/post/parameters/0`)
  // used to type the header as a dangling synthesized name (`N0`) and import
  // it from a non-existent module. The snapshot pins the corrected output.
  'issue-1879-header-pathref': {
    output: {
      target: '../generated/fetch/issue-1879/endpoints.ts',
      schemas: '../generated/fetch/issue-1879/model',
      client: 'fetch',
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-1879/header-pathref.yaml',
    },
  },
  // Issue #2410 (follow-up to PR #3422): OAS 3.1 nullable union variant of
  // the IFormFile $ref in an x-www-form-urlencoded body. Pins that
  // isBinaryScalarSchema recognises `type: ['string','null']` so the
  // url-encoded short-circuit keeps the property type as `string | null`
  // (URLSearchParams-friendly) rather than leaking the Blob alias.
  'issue-2410-nullable-binary': {
    output: {
      target: '../generated/fetch/issue-2410-nullable-binary/endpoints.ts',
      schemas: '../generated/fetch/issue-2410-nullable-binary/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-2410-nullable-binary.yaml',
    },
  },
  // Issue #4177: a multipart/form-data body aliased behind a
  // `components.schemas` $ref must get the same `Blob | File` parts as an
  // inline body, encoding included, while schemas that are never multipart
  // bodies keep their plain `Blob`.
  'issue-4177-shared-form-data-body': {
    output: {
      target:
        '../generated/fetch/issue-4177-shared-form-data-body/endpoints.ts',
      schemas: '../generated/fetch/issue-4177-shared-form-data-body/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-4177-shared-form-data-body.yaml',
    },
  },
  formData: {
    output: {
      target: '../generated/fetch/form-data-optional-request/endpoints.ts',
      schemas: '../generated/fetch/form-data-optional-request/model',
      client: 'fetch',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-data-optional-request.yaml',
      override: {
        transformer: '../transformers/add-version.js',
      },
    },
  },
  formDataWithCustomFetch: {
    output: {
      target: '../generated/fetch/form-data-with-custom-fetch/endpoints.ts',
      schemas: '../generated/fetch/form-data-with-custom-fetch/model',
      client: 'fetch',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-data-optional-request.yaml',
      override: {
        transformer: '../transformers/add-version.js',
      },
    },
  },
  formUrlEncoded: {
    output: {
      target: '../generated/fetch/form-url-encoded/endpoints.ts',
      schemas: '../generated/fetch/form-url-encoded/model',
      client: 'fetch',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-url-encoded.yaml',
    },
  },
  formUrlEncodedCustomFetch: {
    output: {
      target:
        '../generated/fetch/form-url-encoded-with-custom-fetch/endpoints.ts',
      schemas: '../generated/fetch/form-url-encoded-with-custom-fetch/model',
      client: 'fetch',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-url-encoded.yaml',
    },
  },
  binaryRequestBody: {
    output: {
      target: '../generated/fetch/binary-request-body/endpoints.ts',
      schemas: '../generated/fetch/binary-request-body/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/binary-request-body.yaml',
    },
  },
  parameters: {
    output: {
      target: '../generated/fetch/parameters/endpoints.ts',
      schemas: '../generated/fetch/parameters/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/parameters.yaml',
    },
  },
  importFromSubdirectory: {
    output: {
      target: '../generated/fetch/importFromSubdirectory/endpoints.ts',
      schemas: '../generated/fetch/importFromSubdirectory/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/import-from-subdirectory/petstore.yaml',
      parserOptions: { externalRefs: { allow: ['*'] } },
    },
  },
  defaultOnlyResponse: {
    output: {
      target: '../generated/fetch/default-only-response/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/default-response.yaml',
  },
  emptyResponse: {
    output: {
      target: '../generated/fetch/empty-response/endpoints.ts',
      schemas: '../generated/fetch/empty-response/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/empty-response.yaml',
    },
  },
  stream: {
    output: {
      target: '../generated/fetch/stream/endpoints.ts',
      schemas: '../generated/fetch/stream/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/stream.yaml',
    },
  },
  reviver: {
    output: {
      target: '../generated/fetch/reviver/endpoints.ts',
      schemas: '../generated/fetch/reviver/model',
      client: 'fetch',
      mode: 'tags-split',
      override: {
        fetch: {
          jsonReviver: {
            path: '../mutators/custom-reviver.ts',
            default: true,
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
  dateParams: {
    output: {
      target: '../generated/fetch/dateParams/endpoints.ts',
      schemas: '../generated/fetch/dateParams/model',
      client: 'fetch',
      urlEncodeParameters: true,
      mode: 'tags-split',
      override: {
        useDates: true,
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/parameters.yaml',
    },
  },
  urlEncodeParameters: {
    output: {
      target: '../generated/fetch/url-encode-parameters/endpoints.ts',
      client: 'fetch',
      urlEncodeParameters: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'issue-3910-allowReserved': {
    output: {
      target: '../generated/fetch/issue-3910-allowReserved/endpoints.ts',
      client: 'fetch',
      urlEncodeParameters: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3910/issue-3910.yaml',
    },
  },
  usedatesOnlyDateParams: {
    output: {
      target: '../generated/fetch/usedates-only-date-params/endpoints.ts',
      schemas: '../generated/fetch/usedates-only-date-params/model',
      client: 'fetch',
      override: {
        useDates: true,
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/usedates-only-date-params.yaml',
    },
  },
  formatTypeTemporal: {
    output: {
      target: '../generated/fetch/format-type-temporal/endpoints.ts',
      schemas: '../generated/fetch/format-type-temporal/model',
      client: 'fetch',
      override: {
        useDatesTransform: true,
        formatType: {
          date: {
            type: 'Temporal.PlainDate',
            decode: 'Temporal.PlainDate.from',
            encode: 'String',
          },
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
  formatTypeZodCodec: {
    output: {
      target: '../generated/fetch/format-type-zod-codec/endpoints.ts',
      schemas: '../generated/fetch/format-type-zod-codec/model',
      client: 'zod',
      override: {
        formatType: {
          'date-time': {
            type: 'Dayjs',
            import: { name: 'Dayjs', importPath: 'dayjs' },
            zod: {
              codec: 'isoDatetimeCodec',
              codecImport: {
                name: 'isoDatetimeCodec',
                importPath: '../../../mutators/zod-codec',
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
  formatTypeDayjs: {
    output: {
      target: '../generated/fetch/format-type-dayjs/endpoints.ts',
      schemas: '../generated/fetch/format-type-dayjs/model',
      client: 'zod',
      override: {
        formatType: {
          'date-time': {
            type: 'Dayjs',
            import: { name: 'Dayjs', importPath: 'dayjs' },
            zod: {
              transform: 'dayjs',
              transformImport: {
                name: 'dayjs',
                importPath: 'dayjs',
                default: true,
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
  formatTypeZodValidation: {
    output: {
      target: '../generated/fetch/format-type-zod-validation/endpoints.ts',
      schemas: {
        path: '../generated/fetch/format-type-zod-validation/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        useDatesTransform: true,
        fetch: {
          runtimeValidation: true,
        },
        formatType: {
          'date-time': {
            type: 'Dayjs',
            import: { name: 'Dayjs', importPath: 'dayjs' },
            decode: 'dayjs',
            decodeImport: { name: 'dayjs', importPath: 'dayjs', default: true },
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
  forceSuccessResponse: {
    output: {
      target: '../generated/fetch/force-success-response/endpoints.ts',
      schemas: '../generated/fetch/force-success-response/model',
      client: 'fetch',
      override: {
        fetch: {
          forceSuccessResponse: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  forceSuccessResponseWithoutHttpResponseReturnType: {
    output: {
      target:
        '../generated/fetch/force-success-response-no-http-response/endpoints.ts',
      schemas:
        '../generated/fetch/force-success-response-no-http-response/model',
      client: 'fetch',
      override: {
        fetch: {
          forceSuccessResponse: true,
          includeHttpResponseReturnType: false,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  serializeResponseHeaders: {
    output: {
      target: '../generated/fetch/serialize-response-headers/endpoints.ts',
      schemas: '../generated/fetch/serialize-response-headers/model',
      client: 'fetch',
      override: {
        fetch: {
          serializeResponseHeaders: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // ndjson and blob build their return object separately from the json branch.
  serializeResponseHeadersStream: {
    output: {
      target:
        '../generated/fetch/serialize-response-headers-stream/endpoints.ts',
      schemas: '../generated/fetch/serialize-response-headers-stream/model',
      client: 'fetch',
      override: {
        fetch: {
          serializeResponseHeaders: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/stream.yaml',
    },
  },
  serializeResponseHeadersBlob: {
    output: {
      target: '../generated/fetch/serialize-response-headers-blob/endpoints.ts',
      schemas: '../generated/fetch/serialize-response-headers-blob/model',
      client: 'fetch',
      override: {
        fetch: {
          serializeResponseHeaders: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/blob-file.yaml',
    },
  },
  // A mutator owns the whole request, so the generated code cannot convert its
  // headers — the option only changes the type the mutator has to satisfy.
  serializeResponseHeadersMutator: {
    output: {
      target:
        '../generated/fetch/serialize-response-headers-mutator/endpoints.ts',
      schemas: '../generated/fetch/serialize-response-headers-mutator/model',
      client: 'fetch',
      override: {
        fetch: {
          serializeResponseHeaders: true,
        },
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/default-status.yaml',
    },
  },
  requestOptionsHeaders: {
    output: {
      target: '../generated/fetch/request-options-headers/endpoints.ts',
      schemas: '../generated/fetch/request-options-headers/model',
      client: 'fetch',
      override: {
        requestOptions: {
          headers: {
            Authorization: "Bearer ${process.env.API_TOKEN || ''}",
            'X-Static-Header': 'static-value',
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
  lockedRequestOptions: {
    output: {
      target: '../generated/fetch/locked-request-options/endpoints.ts',
      schemas: '../generated/fetch/locked-request-options/model',
      client: 'fetch',
      headers: true,
      override: {
        requestOptions: { cache: 'default' },
        lockedRequestOptions: {
          cache: 'no-store',
          headers: { 'X-Tenant': 'acme' },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/locked-request-options.yaml' },
  },
  zodSchemaResponseSingle: {
    output: {
      target: '../generated/fetch/zod-schema-response-single/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-single/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        fetch: {
          runtimeValidation: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  zodInlineArrayValidation: {
    output: {
      target: '../generated/fetch/zod-inline-array/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-inline-array/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        fetch: {
          runtimeValidation: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/fetch-zod-inline-array.yaml',
    },
  },
  // #4707: an inline array of a `oneOf` of components validates through the union.
  zodUnionArrayValidation: {
    output: {
      target: '../generated/fetch/zod-union-array/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-union-array/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        fetch: {
          runtimeValidation: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/fetch-zod-union-array.yaml',
    },
  },
  // Same spec with validation off — pins that the array path is untouched then.
  zodInlineArrayValidationDisabled: {
    output: {
      target: '../generated/fetch/zod-inline-array-disabled/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-inline-array-disabled/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        fetch: {
          runtimeValidation: false,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/fetch-zod-inline-array.yaml',
    },
  },
  zodSchemaResponseSplit: {
    output: {
      target: '../generated/fetch/zod-schema-response-split/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-split/model',
        type: 'zod',
      },
      mode: 'split',
      indexFiles: false,
      client: 'fetch',
      override: {
        fetch: {
          runtimeValidation: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // A mutator owns the whole request, so the generated `Schema.parse()` call
  // never runs — `includeZodSchemaInArguments` passes the schema to the mutator
  // instead, so it can validate the response itself.
  zodSchemaResponseMutator: {
    output: {
      target: '../generated/fetch/zod-schema-response-mutator/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-mutator/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        includeZodSchemaInArguments: true,
        mutator: {
          path: '../mutators/custom-fetch-zod.ts',
          name: 'customFetch',
        },
        fetch: {
          runtimeValidation: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  zodSchemaResponseTags: {
    output: {
      target: '../generated/fetch/zod-schema-response-tags/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-tags/model',
        type: 'zod',
      },
      mode: 'tags',
      client: 'fetch',
      override: {
        fetch: {
          runtimeValidation: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  zodSchemaResponseTagsSplit: {
    output: {
      target: '../generated/fetch/zod-schema-response-tags-split/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-tags-split/model',
        type: 'zod',
      },
      mode: 'tags-split',
      client: 'fetch',
      override: {
        fetch: {
          runtimeValidation: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  zodSchemaResponseSuffixSingle: {
    output: {
      target:
        '../generated/fetch/zod-schema-response-suffix-single/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-suffix-single/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
        fetch: {
          runtimeValidation: true,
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
  zodSchemaResponseSuffixSplit: {
    output: {
      target:
        '../generated/fetch/zod-schema-response-suffix-split/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-suffix-split/model',
        type: 'zod',
      },
      mode: 'split',
      indexFiles: false,
      client: 'fetch',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
        fetch: {
          runtimeValidation: true,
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
  zodSchemaResponseSuffixTags: {
    output: {
      target: '../generated/fetch/zod-schema-response-suffix-tags/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-suffix-tags/model',
        type: 'zod',
      },
      mode: 'tags',
      client: 'fetch',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
        fetch: {
          runtimeValidation: true,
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
  zodSchemaResponseSuffixTagsSplit: {
    output: {
      target:
        '../generated/fetch/zod-schema-response-suffix-tags-split/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-suffix-tags-split/model',
        type: 'zod',
      },
      mode: 'tags-split',
      client: 'fetch',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
        fetch: {
          runtimeValidation: true,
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
  zodSchemaResponseSuffixSingleNoRuntimeValidation: {
    output: {
      target:
        '../generated/fetch/zod-schema-response-suffix-single-no-runtime-validation/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-suffix-single-no-runtime-validation/model',
        type: 'zod',
      },
      client: 'fetch',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
        fetch: {
          runtimeValidation: false,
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
  zodSchemaResponseSuffixSplitNoRuntimeValidation: {
    output: {
      target:
        '../generated/fetch/zod-schema-response-suffix-split-no-runtime-validation/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-suffix-split-no-runtime-validation/model',
        type: 'zod',
      },
      mode: 'split',
      indexFiles: false,
      client: 'fetch',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
        fetch: {
          runtimeValidation: false,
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
  zodSchemaResponseSuffixTagsNoRuntimeValidation: {
    output: {
      target:
        '../generated/fetch/zod-schema-response-suffix-tags-no-runtime-validation/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-suffix-tags-no-runtime-validation/model',
        type: 'zod',
      },
      mode: 'tags',
      client: 'fetch',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
        fetch: {
          runtimeValidation: false,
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
  zodSchemaResponseSuffixTagsSplitNoRuntimeValidation: {
    output: {
      target:
        '../generated/fetch/zod-schema-response-suffix-tags-split-no-runtime-validation/endpoints.ts',
      schemas: {
        path: '../generated/fetch/zod-schema-response-suffix-tags-split-no-runtime-validation/model',
        type: 'zod',
      },
      mode: 'tags-split',
      client: 'fetch',
      override: {
        components: {
          schemas: {
            suffix: 'Schema',
          },
        },
        fetch: {
          runtimeValidation: false,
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
  wildcardResponses: {
    output: {
      target: '../generated/fetch/wildcard-responses/endpoints.ts',
      schemas: '../generated/fetch/wildcard-responses/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/wildcard-responses.yaml',
    },
  },
  mutatorWithExternal: {
    output: {
      target: '../generated/fetch/mutator-external/endpoints.ts',
      schemas: '../generated/fetch/mutator-external/model',
      client: 'fetch',
      override: {
        mutator: {
          path: '../mutators/with-scss-import.ts',
          name: 'customFetchWithScss',
          external: ['*.scss'],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  mixedContentResponses: {
    output: {
      target: '../generated/fetch/mixed-content-responses/endpoints.ts',
      schemas: '../generated/fetch/mixed-content-responses/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/mixed-content-responses.yaml',
    },
  },
  mixedContentResponsesForceSuccess: {
    output: {
      target:
        '../generated/fetch/mixed-content-responses-force-success/endpoints.ts',
      schemas: '../generated/fetch/mixed-content-responses-force-success/model',
      client: 'fetch',
      override: {
        fetch: {
          forceSuccessResponse: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/mixed-content-responses.yaml',
    },
  },
  fetchArrayFormatRepeat: {
    output: {
      target: '../generated/fetch/array-format-repeat/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          arrayFormat: 'repeat',
        },
      },
    },
    input: {
      target: '../specifications/array-format.yaml',
    },
  },
  fetchArrayFormatBrackets: {
    output: {
      target: '../generated/fetch/array-format-brackets/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          arrayFormat: 'brackets',
        },
      },
    },
    input: {
      target: '../specifications/array-format.yaml',
    },
  },
  fetchArrayFormatComma: {
    output: {
      target: '../generated/fetch/array-format-comma/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          arrayFormat: 'comma',
        },
      },
    },
    input: {
      target: '../specifications/array-format.yaml',
    },
  },
  fetchParamsSerializer: {
    output: {
      target: '../generated/fetch/params-serializer/endpoints.ts',
      schemas: '../generated/fetch/params-serializer/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        paramsSerializer: {
          path: '../mutators/fetch-params-serializer.ts',
          name: 'customParamsSerializer',
        },
      },
    },
    input: {
      target: '../specifications/issue-3326.yaml',
    },
  },
  'issue-3663': {
    output: {
      target: '../generated/fetch/issue-3663/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3663.yaml',
    },
  },
  'issue-3695': {
    output: {
      target: '../generated/fetch/issue-3695/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3695.yaml',
    },
  },
  'dotted-path-params': {
    output: {
      target: '../generated/fetch/dotted-path-params/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/dotted-path-params.yaml',
    },
  },
  'path-item-level-query-params': {
    output: {
      target: '../generated/fetch/path-item-level-query-params/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/path-item-level-query-params/spec.yaml',
    },
  },
  'issue-2381': {
    output: {
      target: '../generated/fetch/issue-2381/endpoints.ts',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        namingConvention: {
          properties: 'camelCase',
        },
      },
    },
    input: {
      target: '../specifications/issue-2381/spec.yaml',
    },
  },
  // The reporter's setup: zod models plus fetch runtime validation. Responses
  // parse from the spec's keys and come back with camelCase keys (#4226).
  'issue-4226': {
    output: {
      target: '../generated/fetch/issue-4226/endpoints.ts',
      schemas: {
        path: '../generated/fetch/issue-4226/model',
        type: 'zod',
      },
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        namingConvention: {
          properties: 'camelCase',
        },
        fetch: {
          runtimeValidation: true,
        },
      },
    },
    input: {
      target: '../specifications/issue-4226/spec.yaml',
    },
  },
  issue3734: {
    output: {
      target: '../generated/fetch/issue-3734/endpoints.ts',
      schemas: '../generated/fetch/issue-3734/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      baseUrl: {
        getBaseUrlFromSpecification: true,
        variables: {
          token: { runtime: 'process.env.TEBEX_TOKEN' },
        },
      },
    },
    input: {
      target: '../specifications/issue-3734/spec.yaml',
    },
  },
  inferredMutator: {
    output: {
      target: '../generated/fetch/inferred-mutator/endpoints.ts',
      schemas: '../generated/fetch/inferred-mutator/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
          inferred: true,
        },
      },
    },
    input: {
      target: '../specifications/inferred-mutator/petstore.yaml',
    },
  },
  datesTransform: {
    output: {
      target: '../generated/fetch/dates-transform/endpoints.ts',
      schemas: '../generated/fetch/dates-transform/model',
      client: 'fetch',
      override: { useDatesTransform: true },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/dates-transform.yaml' },
  },
  datesTransformNoHttpResponse: {
    output: {
      target:
        '../generated/fetch/dates-transform-no-http-response/endpoints.ts',
      schemas: '../generated/fetch/dates-transform-no-http-response/model',
      client: 'fetch',
      override: {
        useDatesTransform: true,
        fetch: {
          includeHttpResponseReturnType: false,
          forceSuccessResponse: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/dates-transform.yaml' },
  },
  datesTransformMutator: {
    output: {
      target: '../generated/fetch/dates-transform-mutator/endpoints.ts',
      schemas: '../generated/fetch/dates-transform-mutator/model',
      client: 'fetch',
      override: {
        useDatesTransform: true,
        mutator: { path: '../mutators/custom-fetch.ts', name: 'customFetch' },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/dates-transform.yaml' },
  },
  datesTransformHookMutator: {
    output: {
      target: '../generated/fetch/dates-transform-hook-mutator/endpoints.ts',
      schemas: '../generated/fetch/dates-transform-hook-mutator/model',
      client: 'fetch',
      override: {
        useDatesTransform: true,
        mutator: {
          path: '../mutators/use-custom-fetch.ts',
          name: 'useCustomFetch',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/dates-transform.yaml' },
  },
  // #4234: the workspace barrel keeps the global schemas file, named with
  // `schemaFileExtension`, alongside the root barrels.
  tagsOperationsSchemaFileExtension: {
    output: {
      target: 'endpoints.ts',
      workspace: '../generated/fetch/tags-operations-schema-file-extension/',
      mode: 'tags-operations',
      client: 'fetch',
      indexFiles: true,
      schemaFileExtension: '.types.ts',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  'fetch-factory': {
    output: {
      target: '../generated/fetch/fetch-factory/endpoints.ts',
      schemas: '../generated/fetch/fetch-factory/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          useRuntimeFetcher: true,
          httpClientInjection: 'factory',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Without response return types the header emits no status-code types, but
  // must still open the factory closure the footer closes.
  'fetch-factory-no-http-response': {
    output: {
      target: '../generated/fetch/fetch-factory-no-http-response/endpoints.ts',
      schemas: '../generated/fetch/fetch-factory-no-http-response/model',
      client: 'fetch',
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          includeHttpResponseReturnType: false,
          httpClientInjection: 'factory',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  sharedRuntime: {
    output: {
      target: '../generated/fetch/shared-runtime/endpoints.ts',
      schemas: '../generated/fetch/shared-runtime/model',
      client: 'fetch',
      mock: true,
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          runtimeImplementationStyle: 'shared',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // The factory wraps the shared-style operations and hands its fetch to the
  // runtime as `options.fetch` (#4520).
  sharedRuntimeFactory: {
    output: {
      target: '../generated/fetch/shared-runtime-factory/endpoints.ts',
      schemas: '../generated/fetch/shared-runtime-factory/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          runtimeImplementationStyle: 'shared',
          httpClientInjection: 'factory',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  sharedRuntimeOptions: {
    output: {
      target: '../generated/fetch/shared-runtime-options/endpoints.ts',
      schemas: {
        path: '../generated/fetch/shared-runtime-options/model',
        type: 'zod',
      },
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          runtimeImplementationStyle: 'shared',
          runtimeValidation: true,
          forceSuccessResponse: true,
          serializeResponseHeaders: true,
          jsonReviver: {
            path: '../mutators/custom-reviver.ts',
            default: true,
          },
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  sharedRuntimeNoEnvelope: {
    output: {
      target: '../generated/fetch/shared-runtime-no-envelope/endpoints.ts',
      schemas: {
        path: '../generated/fetch/shared-runtime-no-envelope/model',
        type: 'zod',
      },
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          runtimeImplementationStyle: 'shared',
          runtimeValidation: true,
          includeHttpResponseReturnType: false,
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  sharedRuntimeDatesTransform: {
    output: {
      target: '../generated/fetch/shared-runtime-dates-transform/endpoints.ts',
      schemas: '../generated/fetch/shared-runtime-dates-transform/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        useDatesTransform: true,
        fetch: {
          runtimeImplementationStyle: 'shared',
        },
      },
    },
    input: {
      target: '../specifications/dates-transform.yaml',
    },
  },
  sharedRuntimeMutator: {
    output: {
      target: '../generated/fetch/shared-runtime-mutator/api/endpoints.ts',
      schemas: '../generated/fetch/shared-runtime-mutator/api/model',
      client: 'fetch',
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
        fetch: {
          runtimeImplementationStyle: 'shared',
          runtimeOutputPath:
            '../generated/fetch/shared-runtime-mutator/runtime.ts',
          clientConfigOutputPath:
            '../generated/fetch/shared-runtime-mutator/client-config.ts',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // A hook mutator declares `use{Op}Hook`, which the factory must return.
  'fetch-factory-hook-mutator': {
    output: {
      target: '../generated/fetch/fetch-factory-hook-mutator/endpoints.ts',
      schemas: '../generated/fetch/fetch-factory-hook-mutator/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        useDatesTransform: true,
        mutator: {
          path: '../mutators/use-custom-fetch.ts',
          name: 'useCustomFetch',
        },
        fetch: {
          httpClientInjection: 'factory',
        },
      },
    },
    input: { target: '../specifications/dates-transform.yaml' },
  },
  // Media types declared with uppercase letters (#4369).
  uppercaseMediaTypes: {
    output: {
      target: '../generated/fetch/uppercase-media-types/endpoints.ts',
      schemas: '../generated/fetch/uppercase-media-types/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/uppercase-media-types.yaml',
    },
  },
  operationManifestSingle: {
    output: {
      target: '../generated/fetch/operation-manifest-single/endpoints.ts',
      client: 'fetch',
      operationManifest: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/parameters.yaml',
    },
  },
  // https://github.com/orval-labs/orval/issues/4528
  operationManifestReadonlyBody: {
    output: {
      target:
        '../generated/fetch/operation-manifest-readonly-body/endpoints.ts',
      client: 'fetch',
      operationManifest: { types: true },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/readonly.yaml',
    },
  },
  // https://github.com/orval-labs/orval/issues/4855
  'issue-4855-reserved-param-names': {
    output: {
      target: '../generated/fetch/issue-4855-reserved-param-names/endpoints.ts',
      schemas: '../generated/fetch/issue-4855-reserved-param-names/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-4855-reserved-param-names.yaml',
    },
  },
  // https://github.com/orval-labs/orval/issues/4855
  'issue-4855-reserved-param-names-named': {
    output: {
      target:
        '../generated/fetch/issue-4855-reserved-param-names-named/endpoints.ts',
      schemas: '../generated/fetch/issue-4855-reserved-param-names-named/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: { useNamedParameters: true },
    },
    input: {
      target: '../specifications/issue-4855-reserved-param-names.yaml',
    },
  },
  singleArgument: {
    output: {
      target: '../generated/fetch/single-argument/endpoints.ts',
      client: 'fetch',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: { fetch: { useSingleArgument: true } },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  returnErrors: {
    output: {
      target: '../generated/fetch/return-errors/endpoints.ts',
      schemas: '../generated/fetch/return-errors/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: { runtimeImplementationStyle: 'shared', returnErrors: true },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  clientFetch: {
    output: {
      target: '../generated/fetch/client-fetch/endpoints.ts',
      schemas: '../generated/fetch/client-fetch/model',
      client: 'fetch',
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: {
          runtimeImplementationStyle: 'shared',
          returnErrors: true,
          clientFetch: {
            path: '../mutators/client-fetch.ts',
            name: 'apiFetch',
          },
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Schemas named `Promise`, `Record` and `Blob` next to the built-ins (#5001).
  schemasNamedLikeGlobals: {
    output: {
      target: '../generated/fetch/schemas-named-like-globals/endpoints.ts',
      client: 'fetch',
      mock: { generators: [{ type: 'msw' }] },
      override: { mock: { required: true, nonNullable: true } },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/schemas-named-like-globals.yaml',
    },
  },
  dateParameters: {
    output: {
      target: '../generated/fetch/date-parameters/endpoints.ts',
      schemas: '../generated/fetch/date-parameters/model',
      client: 'fetch',
      override: { useDates: true },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/date-parameters.yaml' },
  },
  dateParametersShared: {
    output: {
      target: '../generated/fetch/date-parameters-shared/endpoints.ts',
      schemas: '../generated/fetch/date-parameters-shared/model',
      client: 'fetch',
      override: {
        useDates: true,
        fetch: { runtimeImplementationStyle: 'shared' },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/date-parameters.yaml' },
  },
  dateParametersFormatType: {
    output: {
      target: '../generated/fetch/date-parameters-format-type/endpoints.ts',
      schemas: '../generated/fetch/date-parameters-format-type/model',
      client: 'fetch',
      override: {
        formatType: { date: { type: 'Date' }, 'date-time': { type: 'Date' } },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/date-parameters.yaml' },
  },
});
