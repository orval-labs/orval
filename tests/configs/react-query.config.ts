import { defineConfig } from 'orval';

export default defineConfig({
  logLevel: 'error',
  lockedRequestOptions: {
    output: {
      target: '../generated/react-query/locked-request-options/endpoints.ts',
      schemas: '../generated/react-query/locked-request-options/model',
      client: 'react-query',
      httpClient: 'fetch',
      headers: true,
      override: {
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
  lockedRequestOptionsAxios: {
    output: {
      target:
        '../generated/react-query/locked-request-options-axios/endpoints.ts',
      schemas: '../generated/react-query/locked-request-options-axios/model',
      client: 'react-query',
      httpClient: 'axios',
      headers: true,
      override: {
        lockedRequestOptions: {
          timeout: 5000,
          headers: { 'X-Tenant': 'acme' },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/locked-request-options.yaml' },
  },
  bodySchemaNameMatchesOperationId: {
    output: {
      target:
        '../generated/react-query/body-schema-name-matches-operation-id/endpoints.ts',
      schemas:
        '../generated/react-query/body-schema-name-matches-operation-id/model',
      client: 'react-query',
      mode: 'tags-split',
      override: {
        query: {
          version: 5,
          useQuery: true,
          signal: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/body-schema-name-matches-operation-id.yaml',
    },
  },
  issue607: {
    output: {
      target: '../generated/react-query/issue-607/endpoints.ts',
      schemas: '../generated/react-query/issue-607/model',
      client: 'react-query',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-607.yaml',
    },
  },
  issue2999: {
    output: {
      target: '../generated/react-query/issue-2999/endpoints.ts',
      schemas: '../generated/react-query/issue-2999/model',
      client: 'react-query',
      httpClient: 'fetch',
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
        fetch: {
          includeHttpResponseReturnType: false,
        },
        query: {
          version: 5,
          useQuery: true,
          useInvalidate: true,
          usePrefetch: true,
          signal: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-2999.yaml',
    },
  },
  // Follow-up to #2999: a second reporter saw the same "duplicated hook" with
  // `useInfinite` + `runtimeValidation` enabled and suspected that combination
  // triggered the duplicate. It does not — the overload block is still exactly
  // four declarations per hook. This entry reuses the issue-2999 spec with
  // `useInfinite` enabled so the regression test can pin the count under it too.
  issue2999Infinite: {
    output: {
      target: '../generated/react-query/issue-2999-infinite/endpoints.ts',
      schemas: '../generated/react-query/issue-2999-infinite/model',
      client: 'react-query',
      httpClient: 'fetch',
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
        fetch: {
          includeHttpResponseReturnType: false,
        },
        query: {
          version: 5,
          useQuery: true,
          useInvalidate: true,
          usePrefetch: true,
          useInfinite: true,
          signal: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-2999.yaml',
    },
  },
  'issue-2540-external-ref-import-path': {
    output: {
      target:
        '../generated/react-query/issue-2540-external-ref-import-path/endpoints.ts',
      schemas:
        '../generated/react-query/issue-2540-external-ref-import-path/model',
      client: 'react-query',
      mode: 'tags-split',
      // indexFiles:false forces direct file-path imports, which is where #2540's
      // wrong external-YAML-basename path used to surface (the barrel masked it).
      indexFiles: false,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-2540/issue-2540.yaml',
      parserOptions: { externalRefs: { allow: ['*'] } },
    },
  },
  'issue-2912-indexfiles-false-imports': {
    output: {
      target:
        '../generated/react-query/issue-2912-indexfiles-false-imports/endpoints.ts',
      schemas:
        '../generated/react-query/issue-2912-indexfiles-false-imports/model',
      client: 'react-query',
      mode: 'tags-split',
      // indexFiles:false forces direct file-path imports, which is where #2912's
      // bare-ref-name (`notFound` vs `notFoundResponse`) paths used to surface
      // (the barrel masked it).
      indexFiles: false,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-2912/issue-2912.yaml',
    },
  },
  issue2039: {
    output: {
      target: '../generated/react-query/issue-2039/endpoints.ts',
      schemas: '../generated/react-query/issue-2039/model',
      client: 'react-query',
      override: {
        query: {
          mutationOptions: {
            path: '../mutators/custom-mutation.ts',
            name: 'useCustomMutation',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-2039.yaml',
    },
  },
  // #3301: filtering endpoints by tags must not drop unreferenced
  // `components.schemas`. `includeUnreferencedSchemas: true` keeps every schema
  // (including the orphan `UnusedModel`/`UnusedStatus`) while the `stream` tag
  // is still excluded from the generated endpoints.
  'issue-3301-include-unreferenced-schemas': {
    output: {
      target:
        '../generated/react-query/issue-3301-include-unreferenced-schemas/endpoints.ts',
      schemas:
        '../generated/react-query/issue-3301-include-unreferenced-schemas/model',
      client: 'react-query',
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3301/issue-3301.yaml',
      filters: {
        mode: 'exclude',
        tags: ['stream'],
        includeUnreferencedSchemas: true,
      },
    },
  },
  basic: {
    output: {
      target: '../generated/react-query/basic/endpoints.ts',
      schemas: '../generated/react-query/basic/model',
      client: 'react-query',
      mock: true,
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  invalidates: {
    output: {
      target: '../generated/react-query/invalidates/endpoints.ts',
      schemas: '../generated/react-query/invalidates/model',
      client: 'react-query',
      mock: true,
      headers: true,
      override: {
        query: {
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: [
                'listPets',
                // Bug 1 test: showPetById has required path param 'petId'
                // but no params mapping → should generate predicate-based
                // broad invalidation instead of broken getShowPetByIdQueryKey()
                'showPetById',
              ],
            },
            {
              onMutations: ['deletePetById'],
              invalidates: [
                'listPets',
                { query: 'showPetById', params: ['petId'] },
              ],
            },
            {
              // Issue #3152: literal string params (e.g. "@me") should be
              // emitted as string literals, not variable references.
              onMutations: ['createPets'],
              invalidates: [
                {
                  query: 'showPetById',
                  params: [{ literal: '@me' }],
                },
              ],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // #4165: a `mutationOptions` mutator must receive the generated `onSuccess`
  // that carries the `mutationInvalidates` invalidation. Before the fix the
  // handler was emitted but never passed to the mutator, so the configured
  // invalidation silently never ran.
  invalidatesWithMutationOptionsMutator: {
    output: {
      target:
        '../generated/react-query/invalidates-mutation-options-mutator/endpoints.ts',
      schemas:
        '../generated/react-query/invalidates-mutation-options-mutator/model',
      client: 'react-query',
      override: {
        query: {
          // `useHooks: false` keeps the factory a plain function, so the spec
          // can call it and invoke the resulting `onSuccess` directly.
          mutationOptions: {
            path: '../mutators/custom-mutation-options.ts',
            name: 'customMutationOptions',
            useHooks: false,
          },
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['listPets'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  invalidatesTagsSplit: {
    output: {
      target: '../generated/react-query/invalidates-tags-split/endpoints.ts',
      schemas: '../generated/react-query/invalidates-tags-split/model',
      client: 'react-query',
      mode: 'tags-split',
      override: {
        query: {
          mutationInvalidates: [
            {
              // Bug 2 test: createPets (pets tag) invalidates healthCheck
              // (health tag). In tags-split mode, file: './health' must
              // resolve to '../health/health', not './health'.
              onMutations: ['createPets'],
              invalidates: [{ query: 'healthCheck', file: './health' }],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  invalidatesSplitQueryKey: {
    output: {
      target:
        '../generated/react-query/invalidates-split-query-key/endpoints.ts',
      schemas: '../generated/react-query/invalidates-split-query-key/model',
      client: 'react-query',
      override: {
        query: {
          shouldSplitQueryKey: true,
          mutationInvalidates: [
            {
              // shouldSplitQueryKey test: showPetById has required path
              // param but no params mapping → should generate partial
              // key matching with static route segments.
              onMutations: ['createPets'],
              invalidates: ['showPetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  invalidatesBaseUrl: {
    output: {
      target: '../generated/react-query/invalidates-base-url/endpoints.ts',
      schemas: '../generated/react-query/invalidates-base-url/model',
      client: 'react-query',
      // Issue #3534: when baseUrl is set, query keys are prefixed with it
      // (e.g. `${process.env.API_URL}/pets/...`). The broad-invalidation
      // predicate must include the same baseUrl prefix, otherwise it never
      // matches and the invalidation silently no-ops.
      baseUrl: { runtime: 'process.env.API_URL', imports: [] },
      override: {
        query: {
          mutationInvalidates: [
            {
              // showPetById has a required path param but no params mapping →
              // predicate-based broad invalidation. The startsWith() prefix
              // must carry the runtime baseUrl.
              onMutations: ['createPets'],
              invalidates: ['showPetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  invalidatesBaseUrlSplit: {
    output: {
      target:
        '../generated/react-query/invalidates-base-url-split/endpoints.ts',
      schemas: '../generated/react-query/invalidates-base-url-split/model',
      client: 'react-query',
      // Issue #3534 (split-key variant): static baseUrl segments must be
      // included in the partial query key used for broad invalidation.
      baseUrl: 'http://example.com',
      override: {
        query: {
          shouldSplitQueryKey: true,
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['showPetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  invalidatesBaseUrlStatic: {
    output: {
      target:
        '../generated/react-query/invalidates-base-url-static/endpoints.ts',
      schemas: '../generated/react-query/invalidates-base-url-static/model',
      client: 'react-query',
      // Issue #3534 (static baseUrl, default mode): a plain string baseUrl
      // must be baked into the single-quoted startsWith() prefix literal.
      baseUrl: 'http://example.com',
      override: {
        query: {
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['showPetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  invalidatesBaseUrlRuntimeSplit: {
    output: {
      target:
        '../generated/react-query/invalidates-base-url-runtime-split/endpoints.ts',
      schemas:
        '../generated/react-query/invalidates-base-url-runtime-split/model',
      client: 'react-query',
      // Issue #3534 (runtime baseUrl, split mode): the runtime expression must
      // be emitted as an unquoted segment in the partial query key, matching
      // how `getRouteAsArray` unwraps the template tag in the query key array.
      baseUrl: { runtime: 'process.env.API_URL', imports: [] },
      override: {
        query: {
          shouldSplitQueryKey: true,
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['showPetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  invalidatesBaseUrlNonGet: {
    output: {
      target:
        '../generated/react-query/invalidates-base-url-non-get/endpoints.ts',
      schemas: '../generated/react-query/invalidates-base-url-non-get/model',
      client: 'react-query',
      // Issue #3534 (verb-prefixed key + baseUrl): a non-GET operation routed
      // to a Query hook gets a verb-prefixed key (['DELETE', '<route>']). The
      // baseUrl prefix must land on the route element (queryKey[1]) of the
      // predicate, alongside the verb guard on queryKey[0].
      baseUrl: { runtime: 'process.env.API_URL', imports: [] },
      override: {
        operations: {
          deletePetById: {
            query: { useQuery: true },
          },
        },
        query: {
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['deletePetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  shouldFilterQueryKey: {
    output: {
      target: '../generated/react-query/filter-query-key/endpoints.ts',
      schemas: '../generated/react-query/filter-query-key/model',
      client: 'react-query',
      override: {
        query: {
          shouldSplitQueryKey: true,
          shouldFilterQueryKey: true,
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['showPetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  shouldFilterBooleanQueryKey: {
    output: {
      target: '../generated/react-query/filter-boolean-query-key/endpoints.ts',
      schemas: '../generated/react-query/filter-boolean-query-key/model',
      client: 'react-query',
      override: {
        query: {
          shouldSplitQueryKey: true,
          shouldFilterQueryKey: true,
          queryKeyFilter: 'Boolean',
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['showPetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Verifies that when a `mutationInvalidates` rule's `onMutations` list
  // references an operation that is forced into a Query hook via
  // `override.operations[*].query.useQuery`, the rule silently does not
  // fire (because it is wired only on Mutation hooks). Generation should
  // emit a warning explaining the misconfiguration. The snapshot
  // captures the resulting output: `createPets` is a Query hook with no
  // invalidation wiring, while `deletePetById` keeps its Mutation hook
  // and the invalidation wiring as usual.
  invalidatesQueryConflict: {
    output: {
      target:
        '../generated/react-query/invalidates-query-conflict/endpoints.ts',
      schemas: '../generated/react-query/invalidates-query-conflict/model',
      client: 'react-query',
      override: {
        operations: {
          createPets: {
            query: { useQuery: true },
          },
        },
        query: {
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['listPets'],
            },
            {
              onMutations: ['deletePetById'],
              invalidates: ['listPets'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Verifies that when a `mutationInvalidates` rule targets a non-GET
  // operation that has been routed to a Query hook (and thus carries the
  // verb-prefixed cache key), the broad-invalidation fallback path emits
  // a predicate / partial key that accounts for the verb prefix —
  // otherwise `queryKey[0].startsWith('/pets/')` would never match
  // `['DELETE', '/pets/${petId}']` and the invalidation would silently
  // no-op.
  invalidatesNonGetQueryTarget: {
    output: {
      target:
        '../generated/react-query/invalidates-non-get-query-target/endpoints.ts',
      schemas:
        '../generated/react-query/invalidates-non-get-query-target/model',
      client: 'react-query',
      override: {
        operations: {
          deletePetById: {
            query: { useQuery: true },
          },
        },
        query: {
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['deletePetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Verifies that when a non-GET operation is routed to a Query hook
  // (today via per-operation `useQuery: true`, soon globally via the fix
  // for #2376), and the user has configured a custom mutator that exports
  // a `BodyType<T>` wrapper, the generated Query helpers wrap the body
  // type with `BodyType<...>` to stay consistent with the request
  // function's signature. Without this, callers would hit a type error
  // (`CreatePetsBody` is not assignable to `BodyType<CreatePetsBody>`).
  // Closes #2376 — verifies the global `override.query.useQuery: true`
  // setting now propagates to non-GET verbs (POST/PUT/DELETE/PATCH) and
  // emits Query hooks for them, instead of being silently dropped on the
  // old `Verbs.GET ===` gate. The PR-D / PR-C / PR-B preparation PRs
  // ensure cache key collisions, custom-mutator BodyType, and
  // mutationInvalidates conflict warnings are already handled before
  // this gate is lifted.
  globalUseQueryAppliesToNonGet: {
    output: {
      target:
        '../generated/react-query/global-use-query-applies-to-non-get/endpoints.ts',
      schemas:
        '../generated/react-query/global-use-query-applies-to-non-get/model',
      client: 'react-query',
      override: {
        query: {
          useQuery: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Closes #2376 — verifies the previously-silent
  // `override.query.useMutation: false` setting now actually suppresses
  // Mutation hook generation for non-GET operations. Combined with
  // `useQuery: true`, it routes every non-GET operation to a Query hook
  // exclusively, which is the typical setup for APIs that use POST as a
  // read mechanism (e.g. complex search bodies).
  globalUseMutationFalseSuppressesMutationHooks: {
    output: {
      target:
        '../generated/react-query/global-use-mutation-false-suppresses-mutation-hooks/endpoints.ts',
      schemas:
        '../generated/react-query/global-use-mutation-false-suppresses-mutation-hooks/model',
      client: 'react-query',
      override: {
        query: {
          useQuery: true,
          useMutation: false,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Per-operation override now wins over a globally enabled hook
  // (#2376). Without this, `override.operations.<id>.query.useQuery:
  // false` was silently ignored when global `useQuery: true` was set,
  // contradicting the docs example for `override.operations` that uses
  // `useInfinite: false` to opt a single operation out.
  perOperationFalseDisablesGlobalTrue: {
    output: {
      target:
        '../generated/react-query/per-operation-false-disables-global-true/endpoints.ts',
      schemas:
        '../generated/react-query/per-operation-false-disables-global-true/model',
      client: 'react-query',
      override: {
        query: {
          useQuery: true,
        },
        operations: {
          createPets: {
            query: {
              useQuery: false,
            },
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
  // Closes #3358 — a per-operation `override.operations.<id>.query.
  // useMutation: true` now routes a GET operation to a Mutation hook.
  // Previously the verb gate in `query-generator.ts` discarded explicit
  // `useMutation: true` for GET, so the operation stayed a Query hook —
  // the inverse asymmetry of the per-operation `useQuery: true` path
  // that already worked for non-GET verbs.
  perOperationUseMutationOnGet: {
    output: {
      target:
        '../generated/react-query/per-operation-use-mutation-on-get/endpoints.ts',
      schemas:
        '../generated/react-query/per-operation-use-mutation-on-get/model',
      client: 'react-query',
      override: {
        operations: {
          showPetById: {
            query: {
              useMutation: true,
            },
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
  // Closes #2376 — explicit `override.query.useQuery: false` now
  // suppresses Query hook generation even for GET operations, falling
  // back to the Mutation hook (which is rarely useful for GET but is
  // the documented inverse behaviour and was previously silently
  // ignored). This is the defensive matrix entry that guards the
  // `useQuery: false` semantics.
  globalUseQueryFalseSuppressesGetQueryHooks: {
    output: {
      target:
        '../generated/react-query/global-use-query-false-suppresses-get-query-hooks/endpoints.ts',
      schemas:
        '../generated/react-query/global-use-query-false-suppresses-get-query-hooks/model',
      client: 'react-query',
      override: {
        query: {
          useQuery: false,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // The mutator deliberately uses a strict `BodyType<T> = { payload: T; metadata: ... }`
  // envelope so that any generated Query helper that still emits the raw body
  // type (rather than `BodyType<CreatePetsBody>`) would fail to compile. This
  // locks in that every user-facing surface — overload signatures, hook
  // implementation, getXxxQueryOptions, getXxxQueryKey, setQueryData /
  // getQueryData — wraps consistently with the request function's signature.
  bodyTypeWrapNonGetQuery: {
    output: {
      target:
        '../generated/react-query/body-type-wrap-non-get-query/endpoints.ts',
      schemas: '../generated/react-query/body-type-wrap-non-get-query/model',
      client: 'react-query',
      httpClient: 'axios',
      override: {
        mutator: {
          path: '../mutators/custom-client-strict-body.ts',
          name: 'customClientStrictBody',
        },
        operations: {
          createPets: {
            query: {
              useQuery: true,
              useSetQueryData: true,
              useGetQueryData: true,
            },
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
  invalidatesNonGetQueryTargetSplitKey: {
    output: {
      target:
        '../generated/react-query/invalidates-non-get-query-target-split-key/endpoints.ts',
      schemas:
        '../generated/react-query/invalidates-non-get-query-target-split-key/model',
      client: 'react-query',
      override: {
        operations: {
          deletePetById: {
            query: { useQuery: true },
          },
        },
        query: {
          shouldSplitQueryKey: true,
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: ['deletePetById'],
            },
          ],
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // `useBrandedTypes` brands named primitive zod component schemas (#4534).
  zodSchemaBrandedTypes: {
    output: {
      target: '../generated/react-query/zod-schema-branded-types/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/react-query/zod-schema-branded-types/model',
      },
      client: 'react-query',
      httpClient: 'fetch',
      mock: true,
      override: {
        useBrandedTypes: true,
        fetch: { runtimeValidation: true },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/branded-types.yaml',
    },
  },
  zodSchemaBrandedTypesReusable: {
    output: {
      target:
        '../generated/react-query/zod-schema-branded-types-reusable/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/react-query/zod-schema-branded-types-reusable/model',
      },
      client: 'react-query',
      httpClient: 'fetch',
      mock: true,
      override: {
        useBrandedTypes: true,
        zod: { generateReusableSchemas: true },
        fetch: { runtimeValidation: true },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/branded-types.yaml',
    },
  },
  // A custom mutator owns the request, so the generated `Schema.parse()` never
  // runs — `includeZodSchemaInArguments` passes the schema to the mutator
  // instead, which means it has to be imported as a value (#4058).
  zodSchemaResponseMutator: {
    output: {
      target:
        '../generated/react-query/zod-schema-response-mutator/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/react-query/zod-schema-response-mutator/model',
      },
      client: 'react-query',
      httpClient: 'fetch',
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
  // An inline array response is handed to the mutator as `zod.array(Item)`,
  // which needs the element imported as a value and the zod namespace.
  zodSchemaResponseMutatorInlineArray: {
    output: {
      target:
        '../generated/react-query/zod-schema-response-mutator-inline-array/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/react-query/zod-schema-response-mutator-inline-array/model',
      },
      client: 'react-query',
      httpClient: 'fetch',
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
      target: '../specifications/fetch-zod-inline-array.yaml',
    },
  },
  zodSchemaResponse: {
    output: {
      target: '../generated/react-query/zod-schema-response/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/react-query/zod-schema-response/model',
      },
      mock: true,
      client: 'react-query',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  noContentWithDefault: {
    output: {
      target: '../generated/react-query/no-content-with-default/endpoints.ts',
      schemas: '../generated/react-query/no-content-with-default/model',
      mode: 'split',
      client: 'react-query',
      mock: {
        generators: [{ type: 'msw', delay: 0, useExamples: true }],
      },
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/no-content-with-default.yaml',
    },
  },
  petstoreTagsSplit: {
    output: {
      target: '../generated/react-query/petstore-tags-split/endpoints.ts',
      schemas: '../generated/react-query/petstore-tags-split/model',
      mock: true,
      mode: 'tags-split',
      client: 'react-query',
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
        '../generated/react-query/petstore-tags-split-deduplication/endpoints.ts',
      schemas:
        '../generated/react-query/petstore-tags-split-deduplication/model',
      mode: 'tags-split',
      client: 'react-query',
      httpClient: 'fetch',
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
      target: '../generated/react-query/split/endpoints.ts',
      schemas: '../generated/react-query/split/model',
      mock: true,
      mode: 'split',
      client: 'react-query',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTags: {
    output: {
      target: '../generated/react-query/tags/endpoints.ts',
      schemas: '../generated/react-query/tags/model',
      mock: true,
      mode: 'tags',
      client: 'react-query',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreSplitQueryKey: {
    output: {
      target: '../generated/react-query/split-query-key/endpoints.ts',
      schemas: '../generated/react-query/split-query-key/model',
      client: 'react-query',
      override: {
        query: {
          shouldSplitQueryKey: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreCustomMutatorOptions: {
    output: {
      target: '../generated/react-query/custom-mutator-options/endpoints.ts',
      schemas: '../generated/react-query/custom-mutator-options/model',
      client: 'react-query',
      override: {
        query: {
          mutationOptions: {
            path: '../mutators/custom-mutation.ts',
            name: 'useCustomMutation',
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
  httpClientFetch: {
    output: {
      target: '../generated/react-query/http-client-fetch/endpoints.ts',
      schemas: '../generated/react-query/http-client-fetch/model',
      mode: 'tags-split',
      client: 'react-query',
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
  httpClientFetchWithIncludeHttpResponseReturnType: {
    output: {
      target:
        '../generated/react-query/http-client-fetch-with-include-http-response-return-type/endpoints.ts',
      schemas:
        '../generated/react-query/http-client-fetch-with-include-http-response-return-type/model',
      mode: 'tags-split',
      client: 'react-query',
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
  mutator: {
    output: {
      target: '../generated/react-query/mutator/endpoints.ts',
      schemas: '../generated/react-query/mutator/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/custom-instance.ts',
          name: 'customInstance',
        },
        query: {
          useSuspenseQuery: true,
          useSuspenseInfiniteQuery: true,
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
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
  customClient: {
    output: {
      target: '../generated/react-query/mutator-client/endpoints.ts',
      schemas: '../generated/react-query/mutator-client/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: true,
      headers: true,
      override: {
        mutator: {
          path: '../mutators/custom-client.ts',
          name: 'customClient',
        },
        query: {
          useQuery: true,
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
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
  httpClientFetchWithCustomFetch: {
    output: {
      target:
        '../generated/react-query/http-client-fetch-with-custom-fetch/endpoints.ts',
      schemas:
        '../generated/react-query/http-client-fetch-with-custom-fetch/model',
      client: 'react-query',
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
      target: '../specifications/petstore.yaml',
    },
  },
  mutatorMultiArguments: {
    output: {
      target: '../generated/react-query/mutator-multi-arguments/endpoints.ts',
      schemas: '../generated/react-query/mutator-multi-arguments/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/multi-arguments.ts',
          name: 'customInstance',
        },
        query: {
          useQuery: true,
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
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
  errorType: {
    output: {
      target: '../generated/react-query/error-type/endpoints.ts',
      schemas: '../generated/react-query/error-type/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/error-type.ts',
          name: 'customInstance',
        },
        query: {
          useQuery: true,
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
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
  hookMutator: {
    output: {
      target: '../generated/react-query/hook-mutator-axios/endpoints.ts',
      schemas: '../generated/react-query/hook-mutator-axios/model',
      client: 'react-query',
      httpClient: 'axios',
      override: {
        mutator: {
          path: '../mutators/use-custom-instance.ts',
          name: 'useCustomInstance',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  hookMutatorWithExtension: {
    output: {
      target:
        '../generated/react-query/hook-mutator-axios-with-extension/endpoints.ts',
      schemas:
        '../generated/react-query/hook-mutator-axios-with-extension/model',
      client: 'react-query',
      httpClient: 'axios',
      override: {
        mutator: {
          path: '../mutators/use-custom-instance.ts',
          name: 'useCustomInstance',
          extension: '.js',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  hookMutatorWithSecondParameter: {
    output: {
      target:
        '../generated/react-query/hook-mutator-axios-with-second-parameter/endpoints.ts',
      schemas:
        '../generated/react-query/hook-mutator-axios-with-second-parameter/model',
      client: 'react-query',
      httpClient: 'axios',
      override: {
        mutator: {
          path: '../mutators/use-custom-instance-with-second-parameter.ts',
          name: 'useCustomInstance',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  tagHookMutator: {
    output: {
      target: '../generated/react-query/tag-hook-mutator-axios/endpoints.ts',
      schemas: '../generated/react-query/tag-hook-mutator-axios/model',
      client: 'react-query',
      httpClient: 'axios',
      override: {
        tags: {
          pets: {
            mutator: {
              path: '../mutators/use-custom-instance.ts',
              name: 'useCustomInstance',
            },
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
  formData: {
    output: {
      target: '../generated/react-query/form-data/endpoints.ts',
      schemas: '../generated/react-query/form-data/model',
      client: 'react-query',
      httpClient: 'axios',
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
      target: '../specifications/form-data.yaml',
    },
  },
  formDataWithHook: {
    output: {
      target: '../generated/react-query/form-data-with-hook/endpoints.ts',
      schemas: '../generated/react-query/form-data-with-hook/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/use-custom-instance.ts',
          name: 'useCustomInstance',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-data.yaml',
    },
  },
  formDataMutator: {
    output: {
      target: '../generated/react-query/form-data-with-mutator/endpoints.ts',
      schemas: '../generated/react-query/form-data-with-mutator/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/custom-instance.ts',
          name: 'customInstance',
        },
        formData: {
          path: '../mutators/custom-form-data.ts',
          name: 'customFormData',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-data.yaml',
    },
  },
  formUrlEncoded: {
    output: {
      target: '../generated/react-query/form-url-encoded/endpoints.ts',
      schemas: '../generated/react-query/form-url-encoded/model',
      client: 'react-query',
      httpClient: 'axios',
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
      target: '../specifications/form-url-encoded.yaml',
    },
  },
  formUrlEncodedMutator: {
    output: {
      target: '../generated/react-query/formUrlEncoded/endpoints.ts',
      schemas: '../generated/react-query/formUrlEncoded/model',
      client: 'react-query',
      httpClient: 'axios',
      mock: true,
      override: {
        mutator: {
          path: '../mutators/custom-instance.ts',
          name: 'customInstance',
        },
        formUrlEncoded: {
          path: '../mutators/custom-form-url-encoded.ts',
          name: 'customFormUrlEncoded',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/form-url-encoded.yaml',
    },
  },
  importFromSubdirectory: {
    output: {
      target: '../generated/react-query/importFromSubdirectory/endpoints.ts',
      schemas: '../generated/react-query/importFromSubdirectory/model',
      client: 'react-query',
      mode: 'split',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/import-from-subdirectory/petstore.yaml',
      parserOptions: { externalRefs: { allow: ['*'] } },
    },
  },
  deprecated: {
    output: {
      target: '../generated/react-query/deprecated/endpoints.ts',
      schemas: '../generated/react-query/deprecated/model',
      client: 'react-query',
      mock: true,
      override: {
        useDeprecatedOperations: false,
      },
      clean: true,
      formatter: 'prettier',
    },
    input: '../specifications/deprecated.yaml',
  },
  mockOverride: {
    output: {
      target: '../generated/react-query/mockOverride/endpoints.ts',
      schemas: '../generated/react-query/mockOverride/model',
      client: 'react-query',
      mock: true,
      override: {
        mock: {
          arrayMin: 5,
          arrayMax: 15,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  mockWithoutDelay: {
    output: {
      target: '../generated/react-query/mockWithoutDelay/endpoints.ts',
      schemas: '../generated/react-query/mockWithoutDelay/model',
      client: 'react-query',
      mock: {
        generators: [{ type: 'msw', delay: false }],
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  polymorphic: {
    output: {
      target: '../generated/react-query/polymorphic/endpoints.ts',
      schemas: '../generated/react-query/polymorphic/model',
      client: 'react-query',
      mock: true,
      headers: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/polymorphic.yaml',
    },
  },
  namedParameters: {
    output: {
      target: '../generated/react-query/named-parameters/endpoints.ts',
      schemas: '../generated/react-query/named-parameters/model',
      client: 'react-query',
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
  specialCharacters: {
    output: {
      target: '../generated/react-query/special-characters/endpoints.ts',
      schemas: '../generated/react-query/special-characters/model',
      client: 'react-query',
      mock: true,
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/models-with-special-char.yaml',
    },
  },
  // Server-side prefetch: the dehydrated cache must stay serializable.
  prefetchSerializableHeaders: {
    output: {
      target:
        '../generated/react-query/prefetch-serializable-headers/endpoints.ts',
      schemas: '../generated/react-query/prefetch-serializable-headers/model',
      client: 'react-query',
      httpClient: 'fetch',
      override: {
        fetch: {
          serializeResponseHeaders: true,
        },
        query: {
          useSuspenseQuery: true,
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
  usePrefetchWithFunctionMutator: {
    output: {
      target:
        '../generated/react-query/use-prefetch-with-function-mutator/endpoints.ts',
      schemas:
        '../generated/react-query/use-prefetch-with-function-mutator/model',
      client: 'react-query',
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
  usePrefetchWithHookMutator: {
    output: {
      target:
        '../generated/react-query/use-prefetch-with-hook-mutator-axios/endpoints.ts',
      schemas:
        '../generated/react-query/use-prefetch-with-hook-mutator-axios/model',
      client: 'react-query',
      httpClient: 'axios',
      override: {
        mutator: {
          path: '../mutators/use-custom-instance.ts',
          name: 'useCustomInstance',
        },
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
  useInvalidate: {
    output: {
      target: '../generated/react-query/use-invalidate/endpoints.ts',
      schemas: '../generated/react-query/use-invalidate/model',
      client: 'react-query',
      override: {
        query: {
          useInvalidate: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  useInvalidateWithQueryOptionsMutator: {
    output: {
      target:
        '../generated/react-query/use-invalidate-with-query-options-mutator/endpoints.ts',
      schemas:
        '../generated/react-query/use-invalidate-with-query-options-mutator/model',
      client: 'react-query',
      override: {
        query: {
          useInvalidate: true,
          queryOptions: {
            path: '../mutators/custom-query-options.ts',
            name: 'customQueryOptions',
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
  customQueryKeyMutator: {
    output: {
      target: '../generated/react-query/custom-query-key-mutator/endpoints.ts',
      schemas: '../generated/react-query/custom-query-key-mutator/model',
      client: 'react-query',
      headers: true,
      override: {
        query: {
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
          queryKey: {
            path: '../mutators/custom-query-key.ts',
            name: 'customQueryKey',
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
  petstoreCustomQueryOptionsWithOperation: {
    output: {
      target:
        '../generated/react-query/custom-query-options-with-operation/endpoints.ts',
      schemas:
        '../generated/react-query/custom-query-options-with-operation/model',
      client: 'react-query',
      override: {
        query: {
          useInvalidate: true,
          queryOptions: {
            path: '../mutators/custom-query-options-with-operation.ts',
            name: 'customQueryOptionsWithOperation',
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
  useSetQueryData: {
    output: {
      target: '../generated/react-query/use-set-query-data/endpoints.ts',
      schemas: '../generated/react-query/use-set-query-data/model',
      client: 'react-query',
      override: {
        query: {
          useSetQueryData: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  useSetQueryDataMultiParams: {
    output: {
      target:
        '../generated/react-query/use-set-query-data-multi-params/endpoints.ts',
      schemas: '../generated/react-query/use-set-query-data-multi-params/model',
      client: 'react-query',
      override: {
        query: {
          useSetQueryData: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/multi-query-params.yaml',
    },
  },
  useSetQueryDataNamedParams: {
    output: {
      target:
        '../generated/react-query/use-set-query-data-named-params/endpoints.ts',
      schemas: '../generated/react-query/use-set-query-data-named-params/model',
      client: 'react-query',
      override: {
        useNamedParameters: true,
        query: {
          useSetQueryData: true,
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
  useSetQueryDataInfinite: {
    output: {
      target:
        '../generated/react-query/use-set-query-data-infinite/endpoints.ts',
      schemas: '../generated/react-query/use-set-query-data-infinite/model',
      client: 'react-query',
      override: {
        query: {
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
          useSetQueryData: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  useGetQueryData: {
    output: {
      target: '../generated/react-query/use-get-query-data/endpoints.ts',
      schemas: '../generated/react-query/use-get-query-data/model',
      client: 'react-query',
      override: {
        query: {
          useGetQueryData: true,
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // Regression for issue #3269. tags-split + msw + OpenAPI 3.1 anyOf-nullable
  // ($ref + type:null) on both response and request body. Pre-fix this emitted
  // `__Widget` references in the .msw.ts file with no matching import.
  issue3269: {
    output: {
      target: '../generated/react-query/issue-3269/endpoints.ts',
      schemas: '../generated/react-query/issue-3269/model',
      client: 'react-query',
      mode: 'tags-split',
      mock: { generators: [{ type: 'msw' }] },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3269.yaml',
    },
  },
  // Regression for issue #3066. zod schemas + tags-split + non-JSON request
  // body (multipart/form-data and application/x-www-form-urlencoded). Pre-fix
  // the endpoints imported `${OperationName}Body` from a zod schemas index
  // that never re-exported it, since `writeZodSchemasFromVerbs` only scanned
  // `application/json` bodies.
  issue3066: {
    output: {
      target: '../generated/react-query/issue-3066/endpoints.ts',
      schemas: {
        type: 'zod',
        path: '../generated/react-query/issue-3066/model',
      },
      client: 'react-query',
      mode: 'tags-split',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-3066.yaml',
    },
  },
  // Regression for issue #4560. An object or array multipart part whose
  // `encoding.contentType` is `application/json` is sent as a Blob of that
  // type (what Spring's `@RequestPart` binds), not a bare JSON string; a part
  // without an encoding (`note`) is still stringified.
  issue4560: {
    output: {
      target: '../generated/react-query/issue-4560/endpoints.ts',
      schemas: '../generated/react-query/issue-4560/model',
      client: 'react-query',
      httpClient: 'axios',
      mode: 'split',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-4560.yaml',
    },
  },
  // Regression for issue #708. When an operation generates both a regular
  // query and an infinite query, the two must not share a query key, otherwise
  // React Query serves one query's cached data for the other (the infinite
  // `{ pages, pageParams }` shape leaking into the regular query, and vice
  // versa). The infinite query key fn (`getGetListInfiniteQueryKey`) must be
  // distinct from the regular one (`getGetListQueryKey`) and carry an
  // `'infinite'` segment so the cache entries never collide.
  issue708: {
    output: {
      target: '../generated/react-query/issue-708/endpoints.ts',
      schemas: '../generated/react-query/issue-708/model',
      client: 'react-query',
      mode: 'single',
      clean: true,
      formatter: 'prettier',
      override: {
        query: {
          useQuery: true,
          useInfinite: true,
          useInfiniteQueryParam: 'page',
        },
      },
    },
    input: {
      target: '../specifications/issue-708.yaml',
    },
  },
  issue1522: {
    output: {
      target: '../generated/react-query/issue-1522/endpoints.ts',
      schemas: '../generated/react-query/issue-1522/model',
      client: 'react-query',
      allParamsOptional: true,
      clean: true,
      formatter: 'prettier',
      override: {
        query: {
          useInfinite: true,
          useInfiniteQueryParam: 'page',
        },
        operations: {
          listHouseCats: {
            query: {
              queryOptions: {
                path: '../mutators/custom-query-options.ts',
                name: 'customQueryOptions',
              },
            },
          },
        },
      },
    },
    input: {
      target: '../specifications/issue-1522.yaml',
    },
  },
  datesTransform: {
    output: {
      target: '../generated/react-query/dates-transform/endpoints.ts',
      schemas: '../generated/react-query/dates-transform/model',
      client: 'react-query',
      httpClient: 'axios',
      override: {
        useDatesTransform: true,
        mutator: {
          path: '../mutators/custom-instance.ts',
          name: 'customInstance',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/dates-transform.yaml',
    },
  },
  datesTransform31: {
    output: {
      target: '../generated/react-query/dates-transform-3-1/endpoints.ts',
      schemas: '../generated/react-query/dates-transform-3-1/model',
      client: 'react-query',
      httpClient: 'axios',
      override: {
        useDatesTransform: true,
        mutator: {
          path: '../mutators/custom-instance.ts',
          name: 'customInstance',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/dates-transform-3-1.yaml',
    },
  },
  // `useInfiniteQueryParam` as an array: candidates in priority order, resolved
  // per operation. `listPets` pages on `page`, `listBets` on `cursor.marker`,
  // `listEvents` declares both so the earlier candidate `page` wins, and
  // `getStatus` declares neither so it gets no infinite hook at all — the same
  // as a single configured name that the operation does not declare.
  // `listRaces` also declares both, but its per-operation override replaces
  // the global candidate list, so it pages on `cursor.marker`.
  infiniteQueryParamArray: {
    output: {
      target:
        '../generated/react-query/infinite-query-param-array/endpoints.ts',
      schemas: '../generated/react-query/infinite-query-param-array/model',
      client: 'react-query',
      mode: 'single',
      clean: true,
      formatter: 'prettier',
      override: {
        query: {
          useQuery: false,
          useInfinite: true,
          useInfiniteQueryParam: ['page', 'cursor.marker'],
        },
        operations: {
          listRaces: {
            query: {
              useInfiniteQueryParam: ['cursor.marker'],
            },
          },
        },
      },
    },
    input: {
      target: '../specifications/infinite-query-param-array.yaml',
    },
  },
  // `useInfiniteQueryParamLocation: 'body'` (#4025): the page param `offset`
  // is a property of the JSON request body, not a URL query parameter.
  // `exportElements` has no `offset` in its body, so it gets no infinite hook.
  infiniteQueryParamBody: {
    output: {
      target: '../generated/react-query/infinite-query-param-body/endpoints.ts',
      schemas: '../generated/react-query/infinite-query-param-body/model',
      client: 'react-query',
      mode: 'single',
      clean: true,
      formatter: 'prettier',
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
              useSuspenseInfiniteQuery: true,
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
  // The same through a mutator whose `BodyType<T>` wraps the request body, so
  // the spread `{ ...body, offset: pageParam }` must still satisfy it.
  infiniteQueryParamBodyMutator: {
    output: {
      target:
        '../generated/react-query/infinite-query-param-body-mutator/endpoints.ts',
      schemas:
        '../generated/react-query/infinite-query-param-body-mutator/model',
      client: 'react-query',
      mode: 'single',
      clean: true,
      formatter: 'prettier',
      httpClient: 'axios',
      override: {
        mutator: {
          path: '../mutators/custom-client.ts',
          name: 'customClient',
        },
        query: {
          useInfiniteQueryParam: 'offset',
          useInfiniteQueryParamLocation: 'body',
        },
        operations: {
          searchElements: {
            query: {
              useQuery: true,
              useInfinite: true,
              useSuspenseInfiniteQuery: true,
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
  // Named single-file zod schemas (#4100): the client import must name the
  // file itself (`./schemas.zod`), not the default `./index.zod`.
  namedSingleZodSchemas: {
    output: {
      target: '../generated/react-query/named-single-zod-schemas/client.ts',
      schemas: {
        type: 'zod',
        mode: 'single',
        path: '../generated/react-query/named-single-zod-schemas/schemas.zod.ts',
      },
      client: 'react-query',
      httpClient: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTagsOperationsSplit: {
    output: {
      target:
        '../generated/react-query/petstore-tags-operations-split/endpoints.ts',
      schemas: '../generated/react-query/petstore-tags-operations-split/model',
      client: 'react-query',
      mode: 'tags-operations-split',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  petstoreTagsOperations: {
    output: {
      target: '../generated/react-query/petstore-tags-operations/endpoints.ts',
      schemas: '../generated/react-query/petstore-tags-operations/model',
      client: 'react-query',
      mode: 'tags-operations',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  datesTransformFetch: {
    output: {
      target: '../generated/react-query/dates-transform-fetch/endpoints.ts',
      schemas: '../generated/react-query/dates-transform-fetch/model',
      client: 'react-query',
      httpClient: 'fetch',
      override: { useDatesTransform: true },
      clean: true,
      formatter: 'prettier',
    },
    input: { target: '../specifications/dates-transform.yaml' },
  },
  // The page param `before` is an optional query param, so under
  // `exactOptionalPropertyTypes` the merge must not set it to `undefined`
  // (#4223). Typechecked with the flag by typecheck-generated.mjs.
  issue4223: {
    output: {
      target: '../generated/react-query/issue-4223/endpoints.ts',
      schemas: '../generated/react-query/issue-4223/model',
      client: 'react-query',
      tsconfig: {
        compilerOptions: {
          exactOptionalPropertyTypes: true,
        },
      },
      override: {
        query: {
          useInfinite: true,
          useInfiniteQueryParam: 'before',
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/issue-4223.yaml',
    },
  },
  // Hook JSDoc carries the operation's method and path (#4399).
  docsRoute: {
    output: {
      target: '../generated/react-query/docs-route/endpoints.ts',
      schemas: '../generated/react-query/docs-route/model',
      client: 'react-query',
      httpClient: 'fetch',
      override: {
        query: {
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
          docs: { route: true },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  sharedRuntime: {
    output: {
      target: '../generated/react-query/shared-runtime/endpoints.ts',
      schemas: '../generated/react-query/shared-runtime/model',
      client: 'react-query',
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
  sharedRuntimeMutator: {
    output: {
      target: '../generated/react-query/shared-runtime-mutator/endpoints.ts',
      schemas: '../generated/react-query/shared-runtime-mutator/model',
      client: 'react-query',
      clean: true,
      formatter: 'prettier',
      override: {
        mutator: {
          path: '../mutators/custom-fetch.ts',
          name: 'customFetch',
        },
        fetch: {
          runtimeImplementationStyle: 'shared',
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  sharedRuntimeOptions: {
    output: {
      target: '../generated/react-query/shared-runtime-options/endpoints.ts',
      schemas: {
        path: '../generated/react-query/shared-runtime-options/model',
        type: 'zod',
      },
      client: 'react-query',
      clean: true,
      formatter: 'prettier',
      override: {
        query: {
          signal: true,
        },
        fetch: {
          runtimeImplementationStyle: 'shared',
          runtimeValidation: true,
          forceSuccessResponse: true,
          useRuntimeFetcher: true,
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  singleArgument: {
    output: {
      target: '../generated/react-query/single-argument/endpoints.ts',
      client: 'react-query',
      httpClient: 'fetch',
      headers: true,
      clean: true,
      formatter: 'prettier',
      override: {
        fetch: { useSingleArgument: true },
        query: {
          useSuspenseQuery: true,
          useInfinite: true,
          useInfiniteQueryParam: 'limit',
          usePrefetch: true,
          useInvalidate: true,
          useSetQueryData: true,
          useGetQueryData: true,
          mutationInvalidates: [
            {
              onMutations: ['createPets'],
              invalidates: [{ query: 'listPets', params: ['params'] }],
            },
          ],
        },
      },
    },
    input: {
      target: '../specifications/petstore.yaml',
    },
  },
  // The installed TanStack Query predates `streamFn`, so streams get no hook.
  streamedQuery: {
    output: {
      target: '../generated/react-query/streamed-query/endpoints.ts',
      schemas: '../generated/react-query/streamed-query/model',
      client: 'react-query',
      httpClient: 'fetch',
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/streamed-query.yaml',
    },
  },
  // https://github.com/orval-labs/orval/issues/4855
  'issue-4855-reserved-param-names': {
    output: {
      target:
        '../generated/react-query/issue-4855-reserved-param-names/endpoints.ts',
      schemas: '../generated/react-query/issue-4855-reserved-param-names/model',
      client: 'react-query',
      clean: true,
      formatter: 'prettier',
      httpClient: 'fetch',
    },
    input: {
      target: '../specifications/issue-4855-reserved-param-names.yaml',
    },
  },
  queryKeyHeaders: {
    output: {
      target: '../generated/react-query/query-key-headers/endpoints.ts',
      schemas: '../generated/react-query/query-key-headers/model',
      client: 'react-query',
      httpClient: 'fetch',
      headers: true,
      override: {
        query: {
          queryKeyHeaders: ['x-tenant', 'accept-language'],
          useInvalidate: true,
          useSetQueryData: true,
          useGetQueryData: true,
          mutationInvalidates: [
            {
              onMutations: ['createProject'],
              invalidates: [{ query: 'listProjects', params: ['params'] }],
            },
          ],
        },
        operations: {
          searchProjects: { query: { useQuery: true } },
          matchProjects: { query: { useQuery: true } },
          listRegions: { query: { queryKeyHeaders: [] } },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/query-key-headers.yaml',
    },
  },
  queryKeyHeadersWithQueryOptionsMutator: {
    output: {
      target:
        '../generated/react-query/query-key-headers-with-query-options-mutator/endpoints.ts',
      schemas:
        '../generated/react-query/query-key-headers-with-query-options-mutator/model',
      client: 'react-query',
      httpClient: 'fetch',
      headers: true,
      override: {
        query: {
          queryKeyHeaders: ['x-tenant', 'accept-language'],
          useInvalidate: true,
          useSetQueryData: true,
          useGetQueryData: true,
          queryOptions: {
            path: '../mutators/custom-query-options-with-headers.ts',
            name: 'customQueryOptionsWithHeaders',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/query-key-headers.yaml',
      filters: { tags: ['projects'] },
    },
  },
  // https://github.com/orval-labs/orval/issues/4976
  'cache-helper-headers-query-options': {
    output: {
      target:
        '../generated/react-query/cache-helper-headers-query-options/endpoints.ts',
      schemas:
        '../generated/react-query/cache-helper-headers-query-options/model',
      client: 'react-query',
      httpClient: 'fetch',
      headers: true,
      override: {
        query: {
          useGetQueryData: true,
          useSetQueryData: true,
          queryOptions: {
            path: '../mutators/custom-query-options-strict-headers.ts',
            name: 'customQueryOptionsStrictHeaders',
          },
        },
      },
      clean: true,
      formatter: 'prettier',
    },
    input: {
      target: '../specifications/cache-helper-headers.yaml',
    },
  },
});
