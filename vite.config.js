import { defineConfig } from 'vite';

// Frontend lives in web/; the Node server (port 3000) serves /api and the map data in /cities.
export default defineConfig({
  root: 'web',
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000', '/cities': 'http://localhost:3000' },
  },
});
