import { defineConfig } from 'orval';

export default defineConfig({
  logLevel: 'error',
  petstore: {
    output: {
      target: '../generated/ky/petstore/endpoints.ts',
      client: 'fetch',
      httpClient: 'ky',
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Every file declares only the ky types it uses.
  tagsSplitNoHttpResponse: {
    output: {
      target: '../generated/ky/tags-split-no-http-response/endpoints.ts',
      mode: 'tags-split',
      client: 'fetch',
      httpClient: 'ky',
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
  // An optional form body is set on the ky options after they are declared.
  formData: {
    output: {
      target: '../generated/ky/form-data-optional-request/endpoints.ts',
      client: 'fetch',
      httpClient: 'ky',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-data-optional-request.yaml',
    },
  },
  stream: {
    output: {
      target: '../generated/ky/stream/endpoints.ts',
      client: 'fetch',
      httpClient: 'ky',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/stream.yaml',
    },
  },
  reactQuery: {
    output: {
      target: '../generated/ky/react-query/endpoints.ts',
      client: 'react-query',
      httpClient: 'ky',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // The types of ky go to a helpers file without imports.
  reactQueryTagsOperations: {
    output: {
      target: '../generated/ky/react-query-tags-operations/endpoints.ts',
      mode: 'tags-operations',
      client: 'react-query',
      httpClient: 'ky',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
      filters: { operationIds: ['showPetById', 'createPets'] },
    },
  },
  // The user's own ky instance.
  reactQueryMutator: {
    output: {
      target: '../generated/ky/react-query-mutator/endpoints.ts',
      client: 'react-query',
      httpClient: 'ky',
      override: {
        mutator: {
          path: '../mutators/custom-ky.ts',
          name: 'customKy',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  reactQueryZod: {
    output: {
      target: '../generated/ky/react-query-zod/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/ky/react-query-zod/model',
      },
      client: 'react-query',
      httpClient: 'ky',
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
  vueQuery: {
    output: {
      target: '../generated/ky/vue-query/endpoints.ts',
      client: 'vue-query',
      httpClient: 'ky',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  svelteQuery: {
    output: {
      target: '../generated/ky/svelte-query/endpoints.ts',
      client: 'svelte-query',
      httpClient: 'ky',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  solidQuery: {
    output: {
      target: '../generated/ky/solid-query/endpoints.ts',
      client: 'solid-query',
      httpClient: 'ky',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  swr: {
    output: {
      target: '../generated/ky/swr/endpoints.ts',
      client: 'swr',
      httpClient: 'ky',
      override: {
        swr: {
          useSWRMutationForGet: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
});
