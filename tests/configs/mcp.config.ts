import { defineConfig } from 'orval';

export default defineConfig({
  logLevel: 'error',
  directoryTarget: {
    input: '../specifications/empty-response.yaml',
    output: {
      target: '../generated/mcp/directory-target',
      mode: 'single',
      client: 'mcp',
      clean: true,
      fileExtension: '.gen.ts',
      formatter: 'prettier',
    },
  },
  inlineSchemas: {
    input: '../specifications/empty-response.yaml',
    output: {
      target: '../generated/mcp/inline-schemas/custom-handlers.ts',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
    },
  },
  annotationsCoverage: {
    input: '../specifications/mcp-annotations.yaml',
    output: {
      target: '../generated/mcp/annotations-coverage/handlers.ts',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
    },
  },

  petstoreSingle: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/mcp/single/handlers.ts',
      schemas: '../generated/mcp/single/http-schemas',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
    },
  },
  zodSchemaResponse: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/mcp/zod-schema-response/handlers.ts',
      schemas: {
        type: 'zod',
        path: '../generated/mcp/zod-schema-response/http-schemas',
      },
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
    },
  },
  customServer: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/mcp/custom-server/handlers.ts',
      schemas: '../generated/mcp/custom-server/http-schemas',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
      override: {
        mcp: {
          server: {
            path: '../mutators/mcp-custom-server.ts',
            name: 'customServer',
          },
        },
      },
    },
  },
  mutator: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/mcp/mutator/handlers.ts',
      schemas: '../generated/mcp/mutator/http-schemas',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
      },
    },
  },
  cacheHints: {
    input: '../specifications/empty-response.yaml',
    output: {
      target: '../generated/mcp/cache-hints/handlers.ts',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
      override: {
        mcp: {
          cacheHints: {
            'tools/list': { ttlMs: 3_600_000, cacheScope: 'public' },
          },
        },
      },
    },
  },
  customHandler: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/mcp/custom-handler/handlers.ts',
      schemas: '../generated/mcp/custom-handler/http-schemas',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
      override: {
        mcp: {
          handler: {
            path: '../mutators/mcp-custom-handler.ts',
            name: 'customHandler',
          },
        },
      },
    },
  },
  withoutServer: {
    input: '../specifications/empty-response.yaml',
    output: {
      target: '../generated/mcp/without-server/handlers.ts',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
      override: {
        mcp: {
          generateServer: false,
        },
      },
    },
  },
  skills: {
    input: '../specifications/petstore.yaml',
    output: {
      target: '../generated/mcp/skills/handlers.ts',
      schemas: '../generated/mcp/skills/http-schemas',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
      override: {
        mcp: {
          server: {
            path: '../mutators/mcp-custom-server.ts',
            name: 'customServer',
          },
          skills: {
            path: '../specifications/mcp-skills',
            prefix: 'petstore',
            cacheHint: { ttlMs: 3_600_000, cacheScope: 'public' },
          },
        },
      },
    },
  },
  contentQueryParamsAndRawBodies: {
    input: '../specifications/content-query-params-and-raw-bodies.yaml',
    output: {
      target:
        '../generated/mcp/content-query-params-and-raw-bodies/handlers.ts',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
    },
  },
  recursiveSchemas: {
    input: '../specifications/mcp-recursive-schemas.yaml',
    output: {
      target: '../generated/mcp/recursive-schemas/handlers.ts',
      schemas: '../generated/mcp/recursive-schemas/http-schemas',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
    },
  },
  jsonInputs: {
    input: '../specifications/mcp-json-inputs.yaml',
    output: {
      target: '../generated/mcp/json-inputs/handlers.ts',
      schemas: '../generated/mcp/json-inputs/http-schemas',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
      override: {
        useDates: true,
      },
    },
  },
  queryMethod: {
    output: {
      target: '../generated/mcp/query-method/handlers.ts',
      schemas: '../generated/mcp/query-method/http-schemas',
      mode: 'single',
      client: 'mcp',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/query-method.yaml',
    },
  },
  dateParameters: {
    output: {
      target: '../generated/mcp/date-parameters/handlers.ts',
      schemas: '../generated/mcp/date-parameters/http-schemas',
      client: 'mcp',
      mode: 'single',
      override: { useDatesTransform: true },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/date-parameters.yaml' },
  },
});
