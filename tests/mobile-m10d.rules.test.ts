/**
 * SinfonIA Mobile M10d (docs/mobile/PIANO_M10D.md): the forms of the registers follow the same rules
 * in the dashboard, in the Mini App and in the mobile app.
 */
import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

const read = (file: string) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');

describe('one set of rules for the registers (M10d)', () => {
  it('has the same file in both apps', async () => {
    expect(await read('mobile/src/api/sector.ts')).toBe(await read('web/src/api/sector.ts'));
  });
});
