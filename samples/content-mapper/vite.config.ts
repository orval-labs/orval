import orval from 'orval/vite';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  // Serves the client imported from the spec.
  plugins: [orval()],
});
