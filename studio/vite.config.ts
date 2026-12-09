import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The studio only ever talks to the engine through /api and /ws, so the same
// build works behind the Vite dev proxy and when the engine serves it directly.
// The program page (program.html, for OBS) is a second entry with nothing of the
// studio in it; it talks only to the program's own server, on the engine's port + 1.
// The watch window (watch.html, the clip or post being reacted to) is a third entry, served beside the
// studio because the studio opens it; it talks only to the studio window that opened it, never the engine.
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        studio: fileURLToPath(new URL('./index.html', import.meta.url)),
        program: fileURLToPath(new URL('./program.html', import.meta.url)),
        watch: fileURLToPath(new URL('./watch.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      // (Before /ws: the first match wins.)
      '/ws/program': { target: 'ws://127.0.0.1:4748', ws: true },
      '/program/': 'http://127.0.0.1:4748',
      '/api': 'http://127.0.0.1:4747',
      '/ws': { target: 'ws://127.0.0.1:4747', ws: true },
    },
  },
});
