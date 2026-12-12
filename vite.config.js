import { defineConfig } from 'vite';

export default defineConfig({
  cacheDir: './.vite-cache',
  server: {
    host: '127.0.0.1',
    proxy: {
      // Express compares the browser's Origin with the original Host.
      '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
