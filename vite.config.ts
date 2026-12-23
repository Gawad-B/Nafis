import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  // No inlined assets: the server's Content-Security-Policy refuses fonts written as data: addresses.
  build: { outDir: '../../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 1200, assetsInlineLimit: 0 },
  server: { host: '127.0.0.1', port: 5174, proxy: { '/api/': 'http://127.0.0.1:4310' } },
  test: { root: '.', include: ['tests/**/*.test.ts'], environment: 'node', maxWorkers: 2 },
});
