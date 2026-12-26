import { readdir, readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { MIN_CONTRAST_WITH_WHITE } from '../src/core/organization/organization-appearance.js';

/** M10b-1: SinfonIA Mobile takes its colors from the background the administrator chose. */
describe('the look of the web app for the phone', () => {
  const read = (path: string) => readFile(path, 'utf8');

  it('sets only variables the styles declare, with the same contrast as the server', async () => {
    const palette = await read('mobile/src/design-system/palette.ts');
    const tokens = await read('mobile/src/design-system/tokens.css');
    const names = [...palette.matchAll(/'(--gg-[a-z-]+)':/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) expect(tokens).toContain(`${name}:`);
    expect(palette).toContain(`MIN_CONTRAST = ${MIN_CONTRAST_WITH_WHITE};`);
  });

  it('leaves no fixed dark grey in the screens, where a chosen color would not reach', async () => {
    const files = (await readdir('mobile/src', { recursive: true })).filter(
      (f) => f.endsWith('.css') && !f.endsWith('tokens.css'),
    );
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const css = await read(`mobile/src/${file.replaceAll('\\', '/')}`);
      expect(css, file).not.toMatch(/background(-color)?:[^;]*(#2[0-9a-f]{5}|#3[0-9a-f]{5})/i);
      expect(css, file).not.toMatch(/rgba\(32, 33, 35/);
    }
  });
});
