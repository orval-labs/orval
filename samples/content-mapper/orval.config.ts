import { defineConfig } from 'orval';

export default defineConfig({
  petstore: {
    input: './petstore.openapi.yaml',
    output: {
      client: 'fetch',
      baseUrl: 'http://localhost:3000',
      mock: {
        generators: [{ type: 'msw' }, { type: 'faker', schemas: true }],
      },
      // The models, the client and the mocks are imported from the spec, so no
      // file is written. TypeScript reads them through Orval's content mapper, and
      // the bundle through the `orval/vite` plugin.
      contentMapper: { schemas: true, client: true, mock: true },
    },
  },
  todos: {
    input: './todos.openapi.yaml',
    output: {
      // The hooks of TanStack Query are imported from the spec the same way.
      client: 'react-query',
      baseUrl: 'http://localhost:3000',
      contentMapper: { schemas: true, client: true },
    },
  },
});
