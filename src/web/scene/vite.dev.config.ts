// Dev server for the test page only (dev.html). The proxy is used only by dev.html?real=1; the
// pattern keeps it from catching source files such as /api.ts.
// npx vite --config src/web/scene/vite.dev.config.ts --port 5199 --strictPort
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: 'src/web',
  plugins: [react()],
  server: { host: '127.0.0.1', proxy: { '^/api/': 'http://127.0.0.1:4310' } },
});
