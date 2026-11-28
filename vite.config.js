import { defineConfig } from 'vite';

export default defineConfig({
  cacheDir: './.vite-cache',
  server: {
    host: '127.0.0.1',
    proxy: { '/api': 'http://127.0.0.1:3001' },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
