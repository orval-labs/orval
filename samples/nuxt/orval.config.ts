import { defineConfig } from 'orval';

// No `output.target`: with two projects, the module writes each to
// `app/gen/<project name>`.
export default defineConfig({
  pets: {
    input: './petstore.yaml',
    output: { client: 'vue-query', formatter: 'prettier', clean: true },
  },
  account: {
    input: './account.yaml',
    output: { client: 'vue-query', formatter: 'prettier', clean: true },
  },
});
