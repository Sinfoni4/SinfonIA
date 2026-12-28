import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { Plugin } from 'vite';

/**
 * Scrive nel service worker l'elenco dei file dell'app e la loro versione (M11): così alla prima
 * apertura si salvano tutti e, quando ne cambia uno, il browser trova un service worker nuovo.
 */
export function appFiles(): Plugin {
  let outDir = '';
  return {
    name: 'sinfonia-app-files',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const { files, version } = listFiles(outDir);
      const worker = join(outDir, 'sw.js');
      writeFileSync(worker, fillWorker(readFileSync(worker, 'utf8'), files, version));
    },
  };
}

/** I file da tenere sul telefono: tutti tranne il service worker e i caratteri di riserva. */
export function listFiles(dir: string): { files: string[]; version: string } {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .replaceAll('\\', '/'),
    )
    // I «.woff» servono solo a browser che non conoscono i service worker.
    .filter((file) => !['sw.js', 'index.html', '_redirects'].includes(file))
    .filter((file) => !file.endsWith('.woff'))
    .sort();
  const hash = createHash('sha256');
  for (const file of ['index.html', ...files])
    hash.update(file).update(readFileSync(join(dir, file)));
  return { files, version: hash.digest('hex').slice(0, 16) };
}

export function fillWorker(source: string, files: string[], version: string): string {
  const filled = source
    .replace("const VERSION = 'dev';", `const VERSION = '${version}';`)
    .replace('const FILES = [];', `const FILES = ${JSON.stringify(files)};`);
  if (!filled.includes(version) || filled.includes('const FILES = [];')) {
    throw new Error('Il service worker non ha più i segnaposto di versione e file');
  }
  return filled;
}
