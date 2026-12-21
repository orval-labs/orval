# Content mapper

A fetch client whose models come straight from the OpenAPI spec through Orval's TypeScript content mapper.

- `tsconfig.json` registers the mapper with `contentMappers`, so `import type { Pet } from '../petstore.openapi.yaml'` resolves to the types Orval generates from the spec.
- `orval.config.ts` sets `contentMapper.schemas: true`, so the generated client imports its models from the spec and no model file is written.

```bash
vp run generate-api # generate src/api/endpoints.ts
vp run test         # type-check with tsc --noEmit --runExternalCode
```

The mapper needs TypeScript 7.1 or later. See the [content mapper guide](https://orval.dev/docs/guides/content-mapper) for the editor setup.
