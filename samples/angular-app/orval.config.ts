import { faker } from '@faker-js/faker';
import { defineConfig } from 'orval';

const createValidPhone = () =>
  faker.helpers.arrayElement([
    `+1${faker.string.numeric({ length: 10 })}`,
    undefined,
  ]);

const createShowPetMock = () => ({
  id: faker.number.int({ min: 1, max: 99 }),
  name: faker.person.firstName(),
  tag: faker.helpers.arrayElement([faker.word.sample(), undefined]),
  status: faker.helpers.arrayElement(['available', 'pending', 'sold'] as const),
  requiredNullableString: null,
  optionalNullableString: faker.helpers.arrayElement([
    faker.word.sample(),
    null,
    undefined,
  ]),
  phone: faker.helpers.arrayElement([
    `+1${faker.string.numeric({ length: 10 })}`,
    undefined,
  ]),
});

const versionedInput = {
  target: './petstore.yaml',
  override: {
    transformer: 'src/orval/transformer/add-version.ts',
  },
};

const baseOutput = {
  mode: 'tags-split' as const,
  client: 'angular' as const,
  tsconfig: './tsconfig.app.json',
  formatter: 'prettier' as const,
  clean: true,
};

const mswMock = {
  indexMockFiles: true,
  generators: [{ type: 'msw' as const }],
};

const mockOverride = {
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
        data: createShowPetMock,
      },
    },
  },
  mock: {
    properties: {
      '/tag|name/': () => faker.person.lastName(),
      '/phone/': createValidPhone,
    },
  },
};

export default defineConfig({
  petstore: {
    output: {
      ...baseOutput,
      target: 'src/api/http-client/petstoreFromFileSpecWithTransformer.ts',
      schemas: 'src/api/http-client/model',
      mock: mswMock,
      override: {
        ...mockOverride,
        operations: {
          ...mockOverride.operations,
          listPets: {
            ...mockOverride.operations.listPets,
            mutator: 'src/orval/mutator/response-type.ts',
          },
        },
      },
    },
    input: versionedInput,
  },
  petstoreCustomParamsSerializer: {
    output: {
      ...baseOutput,
      target: 'src/api/http-client-custom-params/petstore.ts',
      schemas: 'src/api/http-client-custom-params/model',
      mock: mswMock,
      override: {
        paramsSerializer: 'src/orval/mutator/custom-params-serializer.ts',
        ...mockOverride,
      },
    },
    input: versionedInput,
  },
  petstoreZod: {
    output: {
      ...baseOutput,
      target: 'src/api/endpoints-zod/petstore.ts',
      schemas: {
        type: 'zod',
        path: 'src/api/endpoints-zod/model',
      },
      mock: mswMock,
      override: {
        angular: {
          runtimeValidation: true,
        },
        ...mockOverride,
      },
    },
    input: versionedInput,
  },
  petstoreZodBoth: {
    output: {
      ...baseOutput,
      target: 'src/api/endpoints-zod-both/petstore.ts',
      schemas: {
        type: 'zod',
        path: 'src/api/endpoints-zod-both/model',
      },
      mock: mswMock,
      override: {
        angular: {
          // `both` strategy: safeParse -> console.error(raw ZodError) -> throw.
          runtimeValidation: { strategy: 'both' },
        },
        ...mockOverride,
      },
    },
    input: versionedInput,
  },
  petstoreZodRequestBodies: {
    output: {
      ...baseOutput,
      target: 'src/api/endpoints-zod-request-bodies/petstore.ts',
      schemas: {
        type: 'zod',
        path: 'src/api/endpoints-zod-request-bodies/model',
      },
      override: {
        angular: {
          // Mutations stay HttpClient methods under `both`, so this also
          // covers request-body parsing next to generated resources.
          retrievalClient: 'both',
          runtimeValidation: { strategy: 'throw', requestBodies: true },
        },
      },
    },
    input: versionedInput,
  },
  petstoreHttpResource: {
    output: {
      ...baseOutput,
      target: 'src/api/http-resource/petstore.ts',
      schemas: 'src/api/http-resource/model',
      mock: mswMock,
      override: {
        angular: {
          retrievalClient: 'httpResource',
        },
        ...mockOverride,
        operations: {
          ...mockOverride.operations,
          showPetById: {
            ...mockOverride.operations.showPetById,
            // The response-type mutator needs HttpClient as its second
            // argument, so it can't be used with httpResource. This one takes
            // the request only.
            mutator: {
              path: 'src/orval/mutator/add-tenant.ts',
              name: 'addTenant',
            },
          },
        },
      },
    },
    input: versionedInput,
  },
  petstoreHttpResourceZod: {
    output: {
      ...baseOutput,
      target: 'src/api/http-resource-zod/petstore.ts',
      schemas: {
        type: 'zod',
        path: 'src/api/http-resource-zod/model',
      },
      mock: mswMock,
      override: {
        angular: {
          retrievalClient: 'httpResource',
          runtimeValidation: true,
        },
        ...mockOverride,
      },
    },
    input: versionedInput,
  },
  petstoreHttpBoth: {
    output: {
      ...baseOutput,
      target: 'src/api/http-both/petstore.ts',
      schemas: 'src/api/http-both/model',
      mock: mswMock,
      override: {
        angular: {
          retrievalClient: 'both',
        },
        ...mockOverride,
      },
    },
    input: versionedInput,
  },
  petstoreBaseUrlToken: {
    output: {
      ...baseOutput,
      target: 'src/api/base-url-token/petstore.ts',
      schemas: 'src/api/base-url-token/model',
      // Test-driven output for the `override.angular.baseUrl` DI token
      // feature (see `src/app/base-url-token.spec.ts`): no MSW
      // mocks are wired up since the token composes an absolute/gateway
      // prefix that MSW's relative-route matching doesn't need to see.
      mock: false,
      override: {
        angular: {
          retrievalClient: 'both',
          baseUrl: { apiId: 'petstore' },
        },
      },
    },
    input: versionedInput,
  },
  // Operations with several response media types, see
  // `src/app/http-resource-multi-content-parse.spec.ts`.
  multiContentZod: {
    output: {
      ...baseOutput,
      target: 'src/api/multi-content-zod/multi-content.ts',
      schemas: {
        type: 'zod',
        path: 'src/api/multi-content-zod/model',
      },
      override: {
        angular: {
          retrievalClient: 'httpResource',
          runtimeValidation: true,
        },
      },
    },
    input: { target: './multi-content.yaml' },
  },
  multiContentDates: {
    output: {
      ...baseOutput,
      target: 'src/api/multi-content-dates/multi-content.ts',
      schemas: 'src/api/multi-content-dates/model',
      override: {
        angular: { retrievalClient: 'httpResource' },
        useDates: true,
        useDatesTransform: true,
      },
    },
    input: { target: './multi-content.yaml' },
  },
  multiContentDatesZod: {
    output: {
      ...baseOutput,
      target: 'src/api/multi-content-dates-zod/multi-content.ts',
      schemas: {
        type: 'zod',
        path: 'src/api/multi-content-dates-zod/model',
      },
      override: {
        angular: { retrievalClient: 'httpResource', runtimeValidation: true },
        useDates: true,
        useDatesTransform: true,
      },
    },
    input: { target: './multi-content.yaml' },
  },
  // `both` generates an `HttpClient` service and `httpResource` helpers. See
  // `src/app/nullable-headers.spec.ts`.
  nullableHeaders: {
    output: {
      ...baseOutput,
      mode: 'single',
      target: 'src/api/nullable-headers/items.ts',
      schemas: 'src/api/nullable-headers/model',
      headers: true,
      override: {
        useDates: true,
        angular: {
          retrievalClient: 'both',
        },
        operations: {
          createItem: {
            mutator: {
              path: 'src/orval/mutator/forward-headers.ts',
              name: 'forwardHeaders',
            },
          },
          deleteItems: {
            mutator: {
              path: 'src/orval/mutator/forward-headers.ts',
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
  // See `src/app/bigint-requests.spec.ts`.
  bigintRequests: {
    output: {
      ...baseOutput,
      mode: 'single',
      target: 'src/api/bigint-requests/items.ts',
      schemas: 'src/api/bigint-requests/model',
      headers: true,
      override: {
        useBigInt: true,
        useDatesTransform: true,
        angular: { retrievalClient: 'both' },
        operations: {
          listItemsSerialized: {
            paramsSerializer: 'src/orval/mutator/custom-params-serializer.ts',
          },
          exportTypedItems: { angular: { observeMode: 'separate' } },
          createItemWithMutator: {
            mutator: {
              path: 'src/orval/mutator/bigint-json-body.ts',
              name: 'bigintJsonBody',
            },
          },
        },
      },
    },
    input: { target: '../../tests/specifications/bigint-requests.yaml' },
  },
  // Static `requestOptions` on the service and on the resources. See
  // `src/app/http-resource-request-options.spec.ts`.
  requestOptionsBoth: {
    output: {
      ...baseOutput,
      mode: 'single',
      target: 'src/api/request-options-both/items.ts',
      schemas: 'src/api/request-options-both/model',
      override: {
        angular: { retrievalClient: 'both' },
        requestOptions: {
          withCredentials: true,
          timeout: 5000,
          headers: { 'x-tenant': 'static', 'X-App': 'orval' },
          observe: 'response',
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
      target: '../../tests/specifications/angular-request-options.yaml',
    },
  },
  requestOptionsHttpResource: {
    output: {
      ...baseOutput,
      mode: 'single',
      target: 'src/api/request-options-http-resource/items.ts',
      schemas: 'src/api/request-options-http-resource/model',
      headers: true,
      override: {
        angular: { retrievalClient: 'httpResource' },
        requestOptions: {
          withCredentials: true,
          timeout: 5000,
          headers: { 'x-tenant': 'static', 'X-App': 'orval' },
        },
        operations: {
          getItemReport: {
            mutator: {
              path: 'src/orval/mutator/add-request-id.ts',
              name: 'addRequestId',
            },
          },
          listReports: {
            mutator: {
              path: 'src/orval/mutator/add-request-id.ts',
              name: 'addRequestId',
            },
          },
        },
      },
    },
    input: {
      target: '../../tests/specifications/angular-request-options.yaml',
    },
  },
  // See `src/app/multi-content-request-options.spec.ts`.
  multiContentRequestOptions: {
    output: {
      ...baseOutput,
      mode: 'single',
      target: 'src/api/multi-content-request-options/reports.ts',
      schemas: 'src/api/multi-content-request-options/model',
      headers: true,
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
      target:
        '../../tests/specifications/angular-multi-content-request-options.yaml',
    },
  },
  // Artifact groups: one run writes the client, schemas, MSW and
  // Faker groups to their own directories, each with its own barrel. The
  // `@artifact-groups/*` specifiers are mapped in `tsconfig.json`, standing in
  // for separate packages. `artifact-groups.node.spec.ts` loads the MSW barrel
  // in Node and checks that it never loads `@angular/core`.
  petstoreArtifactGroups: {
    output: {
      ...baseOutput,
      target: 'src/api/artifact-groups/angular',
      indexFiles: true,
      schemas: {
        path: 'src/api/artifact-groups/schemas',
        importPath: '@artifact-groups/schemas',
      },
      mock: {
        indexMockFiles: true,
        generators: [
          { type: 'msw', path: 'src/api/artifact-groups/msw' },
          {
            type: 'faker',
            path: 'src/api/artifact-groups/faker',
            importPath: '@artifact-groups/faker',
            schemas: true,
            schemasPath: 'src/api/artifact-groups/faker/schemas',
          },
        ],
      },
    },
    input: {
      target: './petstore.yaml',
    },
  },
});
