import { defineConfig } from 'vite-plus';

import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  test: {
    silent: 'passed-only',
    projects: [
      {
        extends: true,
        test: {
          name: { label: pkg.name },
          include: [
            'api-generation.spec.ts',
            'handler-preservation.spec.ts',
            'query-key-mutator.spec.ts',
            'query-key-headers.spec.ts',
            'serialize-response-headers.spec.ts',
            'ky-runtime.spec.ts',
            'msw-query-handler-runtime.spec.ts',
            'mixed-content-responses-runtime.spec.ts',
            'streamed-query-runtime.spec.ts',
            'axios-url-runtime.spec.ts',
            'angular-zod-array-validation.spec.ts',
            'angular-observe-methods.spec.ts',
            'fetch-zod-array-validation.spec.ts',
            'query-swr-zod-validation.spec.ts',
            'date-parameters-runtime.spec.ts',
            'dates-transform-request.spec.ts',
            'dates-transform-fetch.spec.ts',
            'mutation-invalidates-options-mutator.spec.ts',
            'fixtures-runtime.spec.ts',
            'reusable-zod-defaults.spec.ts',
            'standard-schema-validation.spec.ts',
            'effect-reusable-runtime.spec.ts',
            'effect-schemas-runtime.spec.ts',
            'valibot-reusable-runtime.spec.ts',
            'valibot-schemas-runtime.spec.ts',
            'validator-defaults-runtime.spec.ts',
            'valibot-model-type-checks.spec.ts',
            'zod-model-type-checks.spec.ts',
            'content-query-params-and-raw-bodies.spec.ts',
            'wire-contract.spec.ts',
          ],
        },
      },
      // Node resolves `solid-js` to its server build, which has no reactivity,
      // so the generated solid-query hooks run against the client build here.
      {
        extends: true,
        resolve: { conditions: ['browser', 'development'] },
        ssr: { resolve: { conditions: ['browser', 'development'] } },
        test: {
          name: { label: `${pkg.name}:solid` },
          include: ['solid-query-reactivity.spec.ts'],
          server: {
            deps: { inline: [/solid-js/, /@tanstack\/solid-query/] },
          },
        },
      },
    ],
  },
});
