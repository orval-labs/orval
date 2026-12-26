import { defineHandler } from 'nuxt/server';

export default defineHandler(() => [
  { id: 1, name: 'Rex', tag: 'dog' },
  { id: 2, name: 'Tom', tag: 'cat' },
]);
