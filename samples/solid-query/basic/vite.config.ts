import { defineConfig } from 'vite-plus';
import solid from 'vite-plugin-solid';
import { msw } from 'msw/vite';

export default defineConfig({
  plugins: [solid(), msw()],
  optimizeDeps: {
    exclude: ['msw'],
  },
});
