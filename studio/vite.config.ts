import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The studio only ever talks to the engine through /api and /ws, so the same
// build works behind the Vite dev proxy and when the engine serves it directly.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4747',
      '/ws': { target: 'ws://127.0.0.1:4747', ws: true },
    },
  },
});
