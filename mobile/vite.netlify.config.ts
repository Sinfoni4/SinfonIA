import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));
const outDir = resolve(rootDir, 'release/netlify-demo');

function netlifyDemoArtifacts() {
  return {
    name: 'sinfonia-netlify-demo',
    closeBundle() {
      const manifestPath = resolve(outDir, 'manifest.webmanifest');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        start_url: string;
        scope: string;
        icons: Array<{ src: string }>;
      };

      manifest.start_url = '/';
      manifest.scope = '/';
      manifest.icons = manifest.icons.map((icon) => ({
        ...icon,
        src: icon.src.replace(/^\/m\//, '/'),
      }));

      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      writeFileSync(resolve(outDir, '_redirects'), '/*    /index.html   200\n');
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss(), netlifyDemoArtifacts()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    outDir,
    emptyOutDir: true,
    sourcemap: false,
  },
});
