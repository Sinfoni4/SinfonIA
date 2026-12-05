/**
 * Fase 5E-1: the ZIP written with Node's zlib, read back entry by entry from its central
 * directory as any ZIP reader does.
 */
import { writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { zip } from '../src/shared/zip.js';

import { unzip } from './helpers/unzip.js';

describe('ZIP files (Fase 5E-1)', () => {
  it('keeps every file whole, with UTF-8 names, deflating only what shrinks', () => {
    const files = [
      { name: 'manifest.json', content: Buffer.from(JSON.stringify({ a: 1, b: 'testo' })) },
      { name: 'documenti/D1 Fattura è.pdf', content: Buffer.alloc(5000, 7) },
      { name: 'vuoto.txt', content: Buffer.alloc(0) },
      { name: 'x.bin', content: Buffer.from([1, 2, 3]) },
    ];
    const file = zip(files, new Date('2026-12-05T10:30:00Z'));
    if (process.env.ZIP_OUT) writeFileSync(process.env.ZIP_OUT, file);
    const read = unzip(file);
    expect(read.map((r) => r.name)).toEqual(files.map((f) => f.name));
    read.forEach((r, i) => expect(r.content.equals(files[i].content)).toBe(true));
    expect(read[1].method).toBe(8);
    expect(read[3].method).toBe(0);
  });
});
