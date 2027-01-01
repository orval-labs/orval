import { defineConfig } from 'orval';

export default defineConfig({
  logLevel: 'error',
  petstore: {
    output: {
      target: '../generated/solid-start/petstore/endpoints.ts',
      schemas: '../generated/solid-start/petstore/model',
      client: 'solid-start',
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
  jsonQueryParams: {
    output: {
      target: '../generated/solid-start/json-query-params/endpoints.ts',
      schemas: '../generated/solid-start/json-query-params/model',
      client: 'solid-start',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/json-query-params.yaml',
    },
  },
  petstoreTagsSplit: {
    output: {
      target: '../generated/solid-start/petstore-tags-split/endpoints.ts',
      schemas: '../generated/solid-start/petstore-tags-split/model',
      mock: true,
      mode: 'tags-split',
      client: 'solid-start',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreSplit: {
    output: {
      target: '../generated/solid-start/split/endpoints.ts',
      schemas: '../generated/solid-start/split/model',
      mock: true,
      mode: 'split',
      client: 'solid-start',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTags: {
    output: {
      target: '../generated/solid-start/tags/endpoints.ts',
      schemas: '../generated/solid-start/tags/model',
      mock: true,
      mode: 'tags',
      client: 'solid-start',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  mutator: {
    output: {
      target: '../generated/solid-start/mutator/endpoints.ts',
      schemas: '../generated/solid-start/mutator/model',
      client: 'solid-start',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/custom-instance.ts',
          name: 'customInstance',
        },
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
      target: '../generated/solid-start/named-parameters/endpoints.ts',
      schemas: '../generated/solid-start/named-parameters/model',
      client: 'solid-start',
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
  formData: {
    output: {
      target: '../generated/solid-start/form-data/endpoints.ts',
      schemas: '../generated/solid-start/form-data/model',
      client: 'solid-start',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-data-optional-request.yaml',
    },
  },
  formUrlEncoded: {
    output: {
      target: '../generated/solid-start/form-url-encoded/endpoints.ts',
      schemas: '../generated/solid-start/form-url-encoded/model',
      client: 'solid-start',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-url-encoded.yaml',
    },
  },
  typedHeaderParameters: {
    output: {
      target: '../generated/solid-start/typed-header-parameters/endpoints.ts',
      schemas: '../generated/solid-start/typed-header-parameters/model',
      client: 'solid-start',
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/typed-header-parameters.yaml',
    },
  },
  dateParameters: {
    output: {
      target: '../generated/solid-start/date-parameters/endpoints.ts',
      schemas: '../generated/solid-start/date-parameters/model',
      client: 'solid-start',
      override: { useDates: true },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/date-parameters.yaml' },
  },
});
