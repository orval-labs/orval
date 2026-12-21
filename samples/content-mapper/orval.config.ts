import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: './petstore.openapi.yaml',
    output: {
      target: './src/api/endpoints.ts',
      client: 'fetch',
      baseUrl: 'http://localhost:3000',
      formatter: 'prettier',
      // The models are imported from the spec, which TypeScript reads through
      // Orval's content mapper, so no model file is written.
      contentMapper: { schemas: true },
    },
  },
});
