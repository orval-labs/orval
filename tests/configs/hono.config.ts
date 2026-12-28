import { defineConfig } from 'orval';

export default defineConfig({
  logLevel: 'error',
  endpointParameters: {
    input: '../specifications/parameters.yaml',
    output: {
      target: '../generated/hono/endpoint-parameters/endpoints.ts',
      schemas: '../generated/hono/endpoint-parameters/schemas',
      mode: 'split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
    },
  },
  zodSchemaResponse: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/hono/zod-schema-response/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/hono/zod-schema-response/schemas',
      },
      mode: 'single',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
    },
  },
  petstoreSingle: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/hono/petstore-single/endpoints.ts',
      mode: 'single',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
    },
  },
  petstoreSplit: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/hono/petstore-split/endpoints.ts',
      mode: 'split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
    },
  },
  petstoreTags: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/hono/petstore-tags/endpoints.ts',
      mode: 'tags',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
    },
  },
  petstoreTagsSplit: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/hono/petstore-tags-split/endpoints.ts',
      mode: 'tags-split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
    },
  },
  petstoreSingleWithCompanionTypes: {
    input: '../specifications/petstore.yaml',
    output: {
      target:
        '../generated/hono/petstore-single-with-companion-types/endpoints.ts',
      mode: 'single',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
      override: {
        zod: {
          generateCompanionTypes: true,
        },
      },
    },
  },
  petstoreSplitWithHandlers: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/hono/petstore-split-with-handlers/endpoints.ts',
      mode: 'split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
      override: {
        hono: {
          handlers:
            '../generated/hono/petstore-split-with-handlers/src/handlers',
        },
      },
    },
  },
  petstoreSplitWithHandlersKebab: {
    input: '../specifications/petstore.yaml',
    output: {
      target:
        '../generated/hono/petstore-split-with-handlers-kebab/endpoints.ts',
      mode: 'split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
      namingConvention: 'kebab-case',
      override: {
        hono: {
          handlers:
            '../generated/hono/petstore-split-with-handlers-kebab/src/handlers',
        },
      },
    },
  },
  petstoreTagsWithHandlers: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/hono/petstore-tags-with-handlers/endpoints.ts',
      mode: 'tags',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
      override: {
        hono: {
          handlers:
            '../generated/hono/petstore-tags-with-handlers/src/handlers',
        },
      },
    },
  },
  petstoreTagsSplitWithZodMutator: {
    input: '../specifications/petstore.yaml',
    output: {
      target:
        '../generated/hono/petstore-tags-split-with-zod-mutator/endpoints.ts',
      mode: 'tags-split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
      override: {
        zod: {
          preprocess: {
            response: {
              name: 'stripNill',
              path: '../mutators/zod-preprocess.ts',
            },
          },
        },
      },
    },
  },
  petstoreTagsSplitWithHandlers: {
    input: '../specifications/petstore.yaml',
    output: {
      target:
        '../generated/hono/petstore-tags-split-with-handlers/endpoints.ts',
      mode: 'tags-split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
      override: {
        hono: {
          handlers:
            '../generated/hono/petstore-tags-split-with-handlers/src/handlers',
        },
      },
    },
  },
  // Regression for #3634: a multi-word/acronym tag ("AB Widget") in tags-split
  // mode must route its handler/zod/context files into the canonical
  // `ab-widget/` directory and be imported by the composite route from there.
  issue3634CompositeRoutesTagsSplit: {
    input: '../specifications/issue-3634.yaml',
    output: {
      target: '../generated/hono/issue-3634/src/endpoints.ts',
      schemas: '../generated/hono/issue-3634/src/schemas',
      mode: 'tags-split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
      override: {
        hono: {
          compositeRoute: '../generated/hono/issue-3634/src/routes.ts',
          validatorOutputPath:
            '../generated/hono/issue-3634/src/endpoints/validator.ts',
        },
      },
    },
  },
  contentQueryParamsAndRawBodies: {
    input: '../specifications/content-query-params-and-raw-bodies.yaml',
    output: {
      target:
        '../generated/hono/content-query-params-and-raw-bodies/endpoints.ts',
      mode: 'single',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
    },
  },
  queryMethod: {
    output: {
      target: '../generated/hono/query-method/endpoints.ts',
      schemas: '../generated/hono/query-method/model',
      mode: 'split',
      client: 'hono',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/query-method.yaml',
    },
  },
});
