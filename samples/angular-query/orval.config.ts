import { faker } from '@faker-js/faker';
import { defineConfig } from 'orval';

const paramsFilter = {
  path: 'src/api/mutator/params-hooks.ts',
  name: 'paramsFilter',
};
const paramsSerializer = {
  path: 'src/api/mutator/params-hooks.ts',
  name: 'paramsSerializer',
};

const withOptions = {
  path: 'src/api/mutator/with-options.ts',
  name: 'withOptions',
};
const otherAccept = {
  requestOptions: { headers: { Accept: 'text/csv' } },
  lockedRequestOptions: { headers: { Accept: 'text/html' } },
};
// The service and the hooks get the same static options, see
// `src/app/request-options.spec.ts`.
const requestOptions = {
  withCredentials: true,
  timeout: 5000,
  headers: { 'x-tenant': 'static', 'X-App': 'orval' },
  params: { format: 'full' },
};
const requestOptionsTags = {
  reports: { requestOptions: { timeout: 60_000 } },
};

export default defineConfig({
  petstoreNoTransformer: {
    output: {
      mode: 'tags-split',
      target: 'src/api/endpoints-no-transformer',
      schemas: 'src/api/model-no-transformer',
      client: 'angular-query',
      httpClient: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        query: {
          signal: true,
        },
      },
    },
    input: {
      target: './petstore.yaml',
    },
  },
  petstoreCustomInstance: {
    output: {
      mode: 'tags-split',
      target: 'src/api/endpoints-custom-instance',
      schemas: 'src/api/model-custom-instance',
      client: 'angular-query',
      httpClient: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        query: {
          signal: true,
        },
        mutator: {
          path: 'src/api/mutator/custom-client-with-error.ts',
          name: 'responseType',
        },
      },
    },
    input: {
      target: './petstore.yaml',
    },
  },
  petstore: {
    output: {
      mode: 'tags-split',
      target: 'src/api/endpoints/petstoreFromFileSpecWithTransformer.ts',
      schemas: 'src/api/model',
      client: 'angular-query',
      httpClient: 'angular',
      mock: {
        generators: [{ type: 'msw' }],
      },
      tsconfig: './tsconfig.app.json',
      clean: true,
      formatter: 'prettier',
      override: {
        query: {
          useInvalidate: true,
          signal: true,
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['listPets'],
            },
            {
              onMutations: ['deletePet', 'updatePet', 'patchPet'],
              invalidates: [
                'listPets',
                { query: 'showPetById', params: ['petId'] },
              ],
            },
            {
              onMutations: ['uploadFile'],
              invalidates: ['listPets'],
            },
          ],
        },
        operations: {
          listPets: {
            mock: {
              properties: () => {
                return {
                  id: () => faker.number.int({ min: 1, max: 99999 }),
                };
              },
            },
          },
          showPetById: {
            mock: {
              data: () => ({
                id: faker.number.int({ min: 1, max: 99 }),
                name: faker.person.firstName(),
                tag: faker.helpers.arrayElement([
                  faker.word.sample(),
                  undefined,
                ]),
              }),
            },
          },
        },
        mock: {
          properties: {
            '/tag|name/': () => faker.person.lastName(),
          },
        },
      },
    },
    input: {
      target: './petstore.yaml',
      override: {
        transformer: 'src/api/transformer/add-version.js',
      },
    },
  },
  petstoreZod: {
    output: {
      mode: 'tags-split',
      target: 'src/api/endpoints-zod',
      schemas: { path: 'src/api/model-zod', type: 'zod' },
      client: 'angular-query',
      httpClient: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        query: {
          signal: true,
          runtimeValidation: { strategy: 'both' },
        },
      },
    },
    input: {
      target: '../../tests/specifications/petstore.yaml',
    },
  },
  // One operation per combination of query param hooks.
  paramsHooks: {
    output: {
      target: 'src/api/endpoints-params-hooks/items.ts',
      schemas: 'src/api/model-params-hooks',
      client: 'angular-query',
      httpClient: 'angular',
      clean: true,
      formatter: 'prettier',
      override: {
        useBigInt: true,
        formatType: {
          'date-time': {
            type: '{ iso: string }',
            encode: '(value: { iso: string }) => value.iso',
          },
        },
        operations: {
          listItems: { paramsFilter },
          listItemsSerialized: { paramsSerializer },
          listItemsFilteredAndSerialized: { paramsFilter, paramsSerializer },
          listItemsWithMutator: {
            paramsFilter,
            paramsSerializer,
            mutator: {
              path: 'src/api/mutator/custom-client-with-error.ts',
              name: 'responseType',
            },
          },
        },
      },
    },
    input: {
      target: './params-hooks.yaml',
    },
  },
  // See `src/app/bigint-requests.spec.ts`.
  bigintRequests: {
    output: {
      target: 'src/api/endpoints-bigint-requests/items.ts',
      schemas: 'src/api/model-bigint-requests',
      client: 'angular-query',
      httpClient: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        useBigInt: true,
        useDatesTransform: true,
        operations: {
          listItemsSerialized: { paramsSerializer },
          createItemWithMutator: {
            mutator: {
              path: 'src/api/mutator/bigint-json-body.ts',
              name: 'bigintJsonBody',
            },
          },
        },
      },
    },
    input: {
      target: '../../tests/specifications/bigint-requests.yaml',
    },
  },
  nullableHeaders: {
    output: {
      target: 'src/api/endpoints-nullable-headers/items.ts',
      schemas: 'src/api/model-nullable-headers',
      client: 'angular-query',
      httpClient: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        useDates: true,
        operations: {
          createItem: {
            mutator: {
              path: 'src/api/mutator/forward-headers.ts',
              name: 'forwardHeaders',
            },
          },
          deleteItems: {
            mutator: {
              path: 'src/api/mutator/forward-headers.ts',
              name: 'forwardHeaders',
            },
          },
        },
      },
    },
    input: {
      target: '../../tests/specifications/nullable-header-parameters.yaml',
    },
  },
  accept: {
    output: {
      target: 'src/api/endpoints-accept/reports.ts',
      schemas: 'src/api/model-accept',
      client: 'angular-query',
      httpClient: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        useDates: true,
        useDatesTransform: true,
        operations: {
          getCsvFile: { query: { shouldSplitQueryKey: true } },
          getNamedCsvFile: { query: { shouldSplitQueryKey: true } },
          getDeclaredItem: {
            query: {
              queryKey: {
                path: 'src/api/mutator/tenant-query-key.ts',
                name: 'tenantQueryKey',
              },
            },
          },
          getNotes: {
            query: {
              queryOptions: {
                path: 'src/api/mutator/append-tenant.ts',
                name: 'appendTenant',
                useHooks: false,
              },
            },
          },
        },
        query: {
          useInvalidate: true,
          useGetQueryData: true,
          useSetQueryData: true,
        },
      },
    },
    input: {
      target: '../../tests/specifications/angular-query-accept.yaml',
    },
  },
  requestOptions: {
    output: {
      target: 'src/api/endpoints-request-options/items.ts',
      schemas: 'src/api/model-request-options',
      client: 'angular-query',
      httpClient: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        requestOptions,
        tags: requestOptionsTags,
        operations: {
          getHealth: { requestOptions: false },
          getLocked: {
            lockedRequestOptions: {
              withCredentials: false,
              headers: { 'X-Tenant': 'locked' },
            },
          },
          getLockedReport: {
            lockedRequestOptions: { headers: { accept: 'text/plain' } },
          },
          getStaticReport: {
            requestOptions: { headers: { ACCEPT: 'text/plain' } },
          },
          getOtherReport: otherAccept,
          getOnlyJsonReport: otherAccept,
          getTextReport: {
            requestOptions: { headers: { Accept: 'text/static' } },
          },
          getLockedTextReport: otherAccept,
          listSerialized: { paramsSerializer },
          listFiltered: {
            paramsFilter: {
              path: 'src/api/mutator/throwing-filter.ts',
              name: 'throwingFilter',
            },
          },
          getWithHttpHeaders: {
            mutator: {
              path: 'src/api/mutator/with-http-headers.ts',
              name: 'withHttpHeaders',
            },
            lockedRequestOptions: { headers: { 'X-Tenant': 'locked' } },
          },
          getWithTwoArguments: {
            mutator: {
              path: 'src/api/mutator/custom-client-with-error.ts',
              name: 'responseType',
            },
          },
          getWithThreeArguments: { mutator: withOptions },
          postWithThreeArguments: {
            mutator: withOptions,
            lockedRequestOptions: {
              withCredentials: false,
              headers: { 'X-Tenant': 'locked' },
            },
          },
        },
      },
    },
    input: {
      target: './request-options.yaml',
    },
  },
  // The reference for `requestOptions` above.
  requestOptionsService: {
    output: {
      target: 'src/api/endpoints-request-options-service/items.ts',
      schemas: 'src/api/model-request-options-service',
      client: 'angular',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        requestOptions,
        tags: requestOptionsTags,
        operations: {
          getHealth: { requestOptions: false },
          listSerialized: { paramsSerializer },
        },
      },
    },
    input: {
      target: './request-options.yaml',
      filters: { tags: ['items', 'reports', 'health', 'locked'] },
    },
  },
});
