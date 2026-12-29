# Content mapper

A fetch client with its mocks, and the hooks of TanStack Query, imported straight from the OpenAPI specs, with no generated file.

- `orval.config.ts` sets `contentMapper: { schemas: true, client: true, mock: true }`, so `orval` writes no file: the models, the client and the MSW and faker mocks are served from the spec.
- `tsconfig.json` registers Orval's TypeScript content mapper with `contentMappers`, so TypeScript resolves `import { listPets, type Pet } from '../petstore.openapi.yaml'`.
- `vite.config.ts` adds the `orval/vite` plugin, so the client imported from the spec runs in the bundle and in the tests.
- `src/todos.tsx` uses a TanStack Query hook imported from `todos.openapi.yaml`, whose project sets `client: 'react-query'`.
- `src/mocks.test.ts` passes the handlers imported from the spec to MSW's `setupServer`.

```bash
vp run test # run the tests, then type-check with tsc --noEmit --runExternalCode
```

The mapper needs TypeScript 7.1 or later. See the [content mapper guide](https://orval.dev/docs/guides/content-mapper) for the editor setup.
