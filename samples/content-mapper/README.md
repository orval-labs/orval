# Content mapper

A fetch client imported straight from the OpenAPI spec, with no generated file.

- `orval.config.ts` sets `contentMapper: { schemas: true, client: true }`, so `orval` writes no file: the models and the client are served from the spec.
- `tsconfig.json` registers Orval's TypeScript content mapper with `contentMappers`, so TypeScript resolves `import { listPets, type Pet } from '../petstore.openapi.yaml'`.
- `vite.config.ts` adds the `orval/vite` plugin, so the client imported from the spec runs in the bundle and in the tests.

```bash
vp run test # run the tests, then type-check with tsc --noEmit --runExternalCode
```

The mapper needs TypeScript 7.1 or later. See the [content mapper guide](https://orval.dev/docs/guides/content-mapper) for the editor setup.
