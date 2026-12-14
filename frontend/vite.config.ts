import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [{
    name: 'shared-assistant-templates',
    transformIndexHtml: {
      order: 'pre',
      handler: html => html.replace(/<!-- (assistantPanel|assistantSkills|tradingDesk) -->/g, (_, name) =>
        readFileSync(new URL('./src/' + name + '.html', import.meta.url), 'utf8')),
    },
  }],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1800,
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        journal: fileURLToPath(new URL('./journal.html', import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('pinets') || id.includes('vela-pinets')) {
              return 'vendor-pine';
            }
            if (id.includes('@luxalgo/vela') || id.includes('vela')) {
              return 'vendor-vela';
            }
            return 'vendor';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8765',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8765',
        ws: true,
      },
    },
  },
});
