import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

import { appFiles } from './build/app-files';

// In sviluppo le chiamate vanno al server locale: il browser vede un solo indirizzo, come dal vero.
const api = process.env.SINFONIA_API ?? 'http://localhost:3000';
const proxied = [
  '/auth',
  '/miniapp',
  '/organization',
  '/practices',
  '/documents',
  '/mobile',
  '/products',
  '/voice',
  '/food-safety',
  '/waste',
  '/winery',
  '/excise',
  '/compliance',
  '/land',
  '/pac',
  '/calls',
  '/grant-applications',
];

export default defineConfig({
  base: '/m/',
  plugins: [react(), tailwindcss(), appFiles()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: Object.fromEntries(proxied.map((path) => [path, { target: api, changeOrigin: false }])),
  },
  preview: {
    port: 4174,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['./src/test/setup.ts'],
    testTimeout: 15_000,
  },
});
