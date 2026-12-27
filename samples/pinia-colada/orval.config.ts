import { defineConfig } from 'orval';

export default defineConfig({
  ...Object.fromEntries(
    (['fetch', 'axios'] as const).flatMap((httpClient) =>
      (['single', 'split', 'tags', 'tags-split'] as const).map((mode) => [
        `${httpClient}-${mode}`,
        {
          input: './openapi.json',
          output: {
            target: `src/gen/${httpClient}-${mode}/client.ts`,
            schemas: `src/gen/${httpClient}-${mode}/models`,
            client: 'pinia-colada',
            httpClient,
            mode,
            baseUrl: '/api',
            override: { fetch: { includeHttpResponseReturnType: false } },
          },
        },
      ]),
    ),
  ),
  ...Object.fromEntries(
    (['fetch', 'axios'] as const).flatMap((httpClient) =>
      (['named', 'no-options', 'required-options'] as const).map((variant) => [
        `${httpClient}-${variant}`,
        {
          input: './openapi.json',
          output: {
            target: `src/gen/${httpClient}-${variant}/client.ts`,
            client: 'pinia-colada',
            httpClient,
            optionsParamRequired: variant === 'required-options',
            override: {
              useNamedParameters: variant === 'named',
              requestOptions: variant !== 'no-options',
              fetch: { includeHttpResponseReturnType: false },
            },
          },
        },
      ]),
    ),
  ),
  kyNamed: {
    input: './openapi.json',
    output: {
      target: 'src/gen/ky-named/client.ts',
      client: 'pinia-colada',
      httpClient: 'ky',
      override: {
        useNamedParameters: true,
        fetch: { includeHttpResponseReturnType: false },
      },
    },
  },
  splitKey: {
    input: './openapi.json',
    output: {
      target: 'src/gen/split-key/client.ts',
      client: 'pinia-colada',
      httpClient: 'fetch',
      override: {
        query: { shouldSplitQueryKey: true },
        fetch: { includeHttpResponseReturnType: false },
      },
    },
  },
  ...Object.fromEntries(
    (['fetch', 'axios', 'hook'] as const).map((variant) => [
      `infinite-${variant}`,
      {
        input: './openapi-paginated.json',
        output: {
          target: `src/gen/infinite-${variant}/client.ts`,
          client: 'pinia-colada',
          httpClient: variant === 'axios' ? 'axios' : 'fetch',
          override: {
            query: { useInfinite: true, useInfiniteQueryParam: 'cursor' },
            fetch: { includeHttpResponseReturnType: false },
            ...(variant === 'hook' && {
              mutator: {
                path: './src/use-custom-fetch.ts',
                name: 'useCustomFetch',
              },
            }),
          },
        },
      },
    ]),
  ),
  custom: {
    input: './openapi.json',
    output: {
      target: 'src/gen/custom/client.ts',
      client: 'pinia-colada',
      httpClient: 'fetch',
      baseUrl: '/api',
      override: {
        mutator: { path: './src/custom-fetch.ts', name: 'customFetch' },
        fetch: { includeHttpResponseReturnType: false },
      },
    },
  },
  customHook: {
    input: './openapi.json',
    output: {
      target: 'src/gen/custom-hook/client.ts',
      client: 'pinia-colada',
      httpClient: 'fetch',
      baseUrl: '/api',
      override: {
        mutator: { path: './src/use-custom-fetch.ts', name: 'useCustomFetch' },
        fetch: { includeHttpResponseReturnType: false },
      },
    },
  },
  customAxios: {
    input: './openapi.json',
    output: {
      target: 'src/gen/custom-axios/client.ts',
      client: 'pinia-colada',
      httpClient: 'axios',
      baseUrl: '/api',
      override: {
        mutator: { path: './src/custom-axios.ts', name: 'customAxios' },
      },
    },
  },
});
