/**
 * SinfonIA Mobile M10d (docs/mobile/PIANO_M10D.md): the modules follow the same rules in the
 * dashboard, in the Mini App and in the mobile app.
 */
import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

const read = (file: string) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');

/** Always edit the copy of web/ and copy it over. */
const SHARED = [
  'sector',
  'foodSafety',
  'foodLots',
  'foodRecalls',
  'waste',
  'ruleFacts',
  'compliance',
  'excise',
  'winery',
  'land',
  'pac',
  'pacRules',
  'calls',
  'grant-applications',
  'documents',
];

describe('one set of rules for the modules (M10d)', () => {
  it.each(SHARED)('has the same %s.ts in both apps', async (name) => {
    expect(await read(`mobile/src/api/${name}.ts`)).toBe(await read(`web/src/api/${name}.ts`));
  });
});
