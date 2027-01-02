import { defineConfig, type OverrideOutput } from 'orval';

// `useDatesTransform` with a mapped `date-time`. The spec keeps dates out of
// path params, which a query key would interpolate as an object.
const datesTransform = (
  name: string,
  override: OverrideOutput = {},
  schemaType?: 'zod',
) => ({
  output: {
    target: `../generated/angular-query/${name}/endpoints.ts`,
    schemas: schemaType
      ? { type: schemaType, path: `../generated/angular-query/${name}/model` }
      : `../generated/angular-query/${name}/model`,
    client: 'angular-query' as const,
    httpClient: 'angular' as const,
    override: {
      query: { signal: true },
      useDatesTransform: true,
      formatType: {
        'date-time': {
          type: 'Temporal.Instant',
          decode: 'Temporal.Instant.from',
          encode: 'String',
        },
      },
      ...override,
    },
    clean: true,
    formatter: 'prettier' as const,
  },
  input: {
    target: '../specifications/angular-dates-transform-tags.yaml',
  },
});

// #4919: `paramsFilter`, then `paramsSerializer`, on a string and an object
// query param.
const paramsHooks = (name: string, override: OverrideOutput = {}) => ({
  output: {
    target: `../generated/angular-query/${name}/endpoints.ts`,
    schemas: `../generated/angular-query/${name}/model`,
    client: 'angular-query' as const,
    httpClient: 'angular' as const,
    override: {
      paramsFilter: {
        path: '../mutators/params-filter.ts',
        name: 'flattenParamsFilter',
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
    target: '../specifications/issue-3326.yaml',
  },
});

// #4921: `HttpClient` returns an event stream as a string.
const eventStream = (
  name: string,
  override: OverrideOutput = {},
  schemaType?: 'zod',
) => ({
  output: {
    target: `../generated/angular-query/${name}/endpoints.ts`,
    schemas: schemaType
      ? { type: schemaType, path: `../generated/angular-query/${name}/model` }
      : `../generated/angular-query/${name}/model`,
    client: 'angular-query' as const,
    httpClient: 'angular' as const,
    override,
    clean: true,
    formatter: 'prettier' as const,
  },
  input: {
    target: '../specifications/angular-query-event-stream.yaml',
  },
});

// #4930: `options.accept` picks one of several success media types.
const accept = (
  name: string,
  { query, ...override }: OverrideOutput = {},
  {
    schemaType,
    headers = true,
  }: { schemaType?: 'zod'; headers?: boolean } = {},
) => ({
  output: {
    target: `../generated/angular-query/${name}/endpoints.ts`,
    schemas: schemaType
      ? { type: schemaType, path: `../generated/angular-query/${name}/model` }
      : `../generated/angular-query/${name}/model`,
    client: 'angular-query' as const,
    httpClient: 'angular' as const,
    headers,
    override: {
      ...override,
      query: {
        useInfinite: true,
        useInfiniteQueryParam: 'page',
        usePrefetch: true,
        useInvalidate: true,
        useSetQueryData: true,
        useGetQueryData: true,
        ...query,
      },
    },
    clean: true,
    formatter: 'prettier' as const,
  },
  input: {
    target: '../specifications/angular-query-accept.yaml',
  },
});

// #4920: static, per-call and locked request options.
const requestOptions = (name: string, override: OverrideOutput = {}) => ({
  output: {
    target: `../generated/angular-query/${name}/endpoints.ts`,
    schemas: `../generated/angular-query/${name}/model`,
    client: 'angular-query' as const,
    httpClient: 'angular' as const,
    headers: true,
    override: {
      requestOptions: {
        withCredentials: false,
        timeout: 5000,
        headers: { 'X-App': 'orval' },
      },
      lockedRequestOptions: {
        withCredentials: true,
        headers: { 'X-Tenant': 'locked' },
      },
      operations: {
        getPublicReport: { requestOptions: false },
      },
      query: { usePrefetch: true },
      ...override,
    },
    clean: true,
    formatter: 'prettier' as const,
  },
  input: {
    target: '../specifications/angular-multi-content-request-options.yaml',
  },
});

export default defineConfig({
  logLevel: 'error',
  basic: {
    output: {
      target: '../generated/angular-query/basic/endpoints.ts',
      schemas: '../generated/angular-query/basic/model',
      client: 'angular-query',
      httpClient: 'angular',
      override: {
        query: {
          signal: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  tagsSplit: {
    output: {
      target: '../generated/angular-query/tags-split/endpoints.ts',
      schemas: '../generated/angular-query/tags-split/model',
      client: 'angular-query',
      httpClient: 'angular',
      mode: 'tags-split',
      override: {
        query: {
          signal: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  split: {
    output: {
      target: '../generated/angular-query/split/endpoints.ts',
      schemas: '../generated/angular-query/split/model',
      client: 'angular-query',
      httpClient: 'angular',
      mode: 'split',
      override: {
        query: {
          signal: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  usePrefetch: {
    output: {
      target: '../generated/angular-query/use-prefetch/endpoints.ts',
      schemas: '../generated/angular-query/use-prefetch/model',
      client: 'angular-query',
      httpClient: 'angular',
      override: {
        query: {
          usePrefetch: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  urlEncodeParameters: {
    output: {
      target: '../generated/angular-query/url-encode-parameters/endpoints.ts',
      schemas: '../generated/angular-query/url-encode-parameters/model',
      client: 'angular-query',
      httpClient: 'angular',
      mock: true,
      urlEncodeParameters: true,
      override: {
        query: {
          signal: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // `useInfiniteQueryParamLocation: 'body'` (#4025): the page param `offset`
  // is a property of the JSON request body, not a URL query parameter.
  // `exportElements` has no `offset` in its body, so it gets no infinite hook.
  infiniteQueryParamBody: {
    output: {
      target:
        '../generated/angular-query/infinite-query-param-body/endpoints.ts',
      schemas: '../generated/angular-query/infinite-query-param-body/model',
      client: 'angular-query',
      mode: 'single',
      clean: true,
      formatter: 'prettier',
      httpClient: 'angular',
      override: {
        query: {
          useInfiniteQueryParam: 'offset',
          useInfiniteQueryParamLocation: 'body',
        },
        operations: {
          searchElements: {
            query: {
              useQuery: true,
              useInfinite: true,
              useSuspenseInfiniteQuery: false,
            },
          },
          searchGroupElements: { query: { useInfinite: true } },
          searchTaggedElements: { query: { useInfinite: true } },
          exportElements: { query: { useInfinite: true } },
        },
      },
    },
    input: {
      target: '../specifications/infinite-query-param-body.yaml',
    },
  },
  typedHeaderParameters: {
    output: {
      target: '../generated/angular-query/typed-header-parameters/endpoints.ts',
      schemas: '../generated/angular-query/typed-header-parameters/model',
      client: 'angular-query',
      httpClient: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/typed-header-parameters.yaml',
    },
  },
  // #4592: `useDatesTransform` converts dates in the `HttpClient` request
  // functions, through a custom mutator, and before Zod validates the body.
  datesTransform: datesTransform('dates-transform'),
  datesTransformMutator: datesTransform('dates-transform-mutator', {
    mutator: {
      path: '../mutators/custom-client-angular-query.ts',
      name: 'customClient',
    },
  }),
  datesTransformZod: datesTransform(
    'dates-transform-zod',
    { query: { signal: true, runtimeValidation: true } },
    'zod',
  ),
  jsonQueryParams: {
    output: {
      target: '../generated/angular-query/json-query-params/endpoints.ts',
      schemas: '../generated/angular-query/json-query-params/model',
      client: 'angular-query',
      httpClient: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/json-query-params.yaml',
    },
  },
  bigintRequests: {
    output: {
      target: '../generated/angular-query/bigint-requests/endpoints.ts',
      schemas: '../generated/angular-query/bigint-requests/model',
      client: 'angular-query',
      httpClient: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        useBigInt: true,
      },
    },
    input: {
      target: '../specifications/bigint-requests.yaml',
    },
  },
  queryMethod: {
    output: {
      target: '../generated/angular-query/query-method/endpoints.ts',
      schemas: '../generated/angular-query/query-method/model',
      client: 'angular-query',
      httpClient: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/query-method.yaml',
    },
  },
  bodylessResponse: {
    output: {
      target: '../generated/angular-query/bodyless-response/endpoints.ts',
      client: 'angular-query',
      httpClient: 'angular',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/bodyless-response.yaml',
    },
  },
  eventStream: eventStream('event-stream'),
  eventStreamZod: eventStream(
    'event-stream-zod',
    { query: { runtimeValidation: true } },
    'zod',
  ),
  paramsHooks: paramsHooks('params-hooks'),
  paramsHooksMutator: paramsHooks('params-hooks-mutator', {
    mutator: {
      path: '../mutators/custom-client-angular-query.ts',
      name: 'customClient',
    },
  }),
  accept: accept('accept', {
    operations: {
      getCsvFile: { query: { shouldSplitQueryKey: true } },
      getNamedCsvFile: { query: { shouldSplitQueryKey: true } },
      getDeclaredItem: {
        query: {
          queryKey: {
            path: '../mutators/custom-query-key.ts',
            name: 'customQueryKey',
          },
        },
      },
      getNotes: {
        query: {
          queryOptions: {
            path: '../mutators/append-tenant.ts',
            name: 'appendTenant',
            useHooks: false,
          },
        },
      },
    },
  }),
  acceptZod: accept(
    'accept-zod',
    {
      useDates: true,
      useDatesTransform: true,
      query: { runtimeValidation: true },
    },
    { schemaType: 'zod' },
  ),
  acceptQueryKey: accept(
    'accept-query-key',
    {
      query: {
        queryKey: {
          path: '../mutators/custom-query-key.ts',
          name: 'customQueryKey',
        },
      },
    },
    { headers: false },
  ),
  requestOptions: requestOptions('request-options'),
  requestOptionsMutator: requestOptions('request-options-mutator', {
    mutator: {
      path: '../mutators/custom-client-angular-query-options.ts',
      name: 'customClientWithOptions',
    },
  }),
});
