import { defineConfig } from 'orval';

export default defineConfig({
  logLevel: 'error',
  fetch: {
    output: {
      target: '../generated/pinia-colada/fetch/endpoints.ts',
      client: 'pinia-colada',
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  axiosSplitKeyInfinite: {
    output: {
      target: '../generated/pinia-colada/axios-split-key-infinite/endpoints.ts',
      client: 'pinia-colada',
      httpClient: 'axios',
      override: {
        useNamedParameters: true,
        query: {
          shouldSplitQueryKey: true,
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
      // Adds a path parameter with a schema default.
      override: {
        transformer: '../transformers/add-version.js',
      },
    },
  },
  kyRequiredOptions: {
    output: {
      target: '../generated/pinia-colada/ky-required-options/endpoints.ts',
      client: 'pinia-colada',
      httpClient: 'ky',
      optionsParamRequired: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  hookMutator: {
    output: {
      target: '../generated/pinia-colada/hook-mutator/endpoints.ts',
      client: 'pinia-colada',
      override: {
        mutator: {
          path: '../mutators/use-custom-fetch.ts',
          name: 'useCustomFetch',
        },
        query: { useInfinite: true, useInfiniteQueryParam: 'limit' },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // The page param is optional, so under `exactOptionalPropertyTypes` the merge
  // must not set it to `undefined`. typecheck-generated.mjs compiles this
  // output with the flag.
  exactOptionalInfinite: {
    output: {
      target: '../generated/pinia-colada/exact-optional-infinite/endpoints.ts',
      client: 'pinia-colada',
      tsconfig: {
        compilerOptions: {
          exactOptionalPropertyTypes: true,
        },
      },
      override: {
        query: { useInfinite: true, useInfiniteQueryParam: 'before' },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-4223.yaml',
    },
  },
});
