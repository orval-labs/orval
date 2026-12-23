import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: './petstore.openapi.yaml',
    output: {
      client: 'fetch',
      baseUrl: 'http://localhost:3000',
      // The models and the client are imported from the spec, so no file is
      // written. TypeScript reads them through Orval's content mapper, and
      // the bundle through the `orval/vite` plugin.
      contentMapper: { schemas: true, client: true },
    },
  },
});
