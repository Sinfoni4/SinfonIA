/**
 * SinfonIA Mobile M8: the app served under /m holds no fake data. The demo (mobile/src/demo) is never
 * among what it imports, and the demo never calls the server.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const SRC = resolve('mobile/src');

function reachable(entry: string): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!/\.tsx?$/.test(file)) return;
    const text = readFileSync(file, 'utf8');
    for (const [, name] of text.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)) {
      const base = name.startsWith('@/')
        ? resolve(SRC, name.slice(2))
        : name.startsWith('.')
          ? resolve(dirname(file), name)
          : null;
      if (!base) continue;
      const found = ['', '.ts', '.tsx', '/index.ts']
        .map((ending) => base + ending)
        .find((path) => existsSync(path) && /\.\w+$/.test(path));
      if (!found) throw new Error(`Import not found: ${name} in ${file}`);
      visit(found);
    }
  };
  visit(resolve(SRC, entry));
  return seen;
}
const fake = (files: Set<string>) =>
  [...files].filter((f) => /[\\/](mock|demo)[\\/]|fixtures?\./.test(f.slice(SRC.length)));

describe('the app and its demo (M8)', () => {
  it('the app reaches no fake data', () => {
    const files = reachable('main.tsx');
    expect(files.size).toBeGreaterThan(15);
    expect(fake(files)).toEqual([]);
  });

  it('the demo does, and never reaches the calls to the server', () => {
    const files = reachable('demo/main.tsx');
    expect(fake(files).length).toBeGreaterThan(3);
    expect([...files].some((f) => /[\\/]session[\\/]|[\\/]api[\\/]http\.ts$/.test(f))).toBe(false);
  });
});
