import { defineConfig } from 'vite-plus';
import react from '@vitejs/plugin-react';
import { msw } from 'msw/vite';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), msw()],
});
