// Vite for the browser test: the real app, its /api proxied to the MOCK API
// (e2e/mockApi.mjs) instead of the backend, on ports that never collide with
// a developer's own `npm run dev` (5173) or backend (3000).
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export const E2E_APP_PORT = 5199;
export const E2E_API_PORT = 3999;

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  plugins: [react()],
  logLevel: 'warn',
  server: {
    port: E2E_APP_PORT,
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${E2E_API_PORT}` },
  },
});
