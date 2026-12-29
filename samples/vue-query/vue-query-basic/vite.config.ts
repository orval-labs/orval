import vue from '@vitejs/plugin-vue';
import { msw } from 'msw/vite';
import { defineConfig } from 'vite-plus';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [vue(), msw()],
  optimizeDeps: {
    include: ['axios'],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/setupTests.ts'],
  },
});
