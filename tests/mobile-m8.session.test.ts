/**
 * SinfonIA Mobile M8 (docs/mobile/PIANO.md): the dashboard and the mobile app renew the same login
 * cookie, so they must wait for each other with the same lock.
 */
import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

const read = (file: string) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');

describe('one login cookie, two apps (M8)', () => {
  it('has the same lock in both', async () => {
    const [web, mobile] = await Promise.all([
      read('web/src/session/cookie-lock.ts'),
      read('mobile/src/session/cookie-lock.ts'),
    ]);
    expect(mobile).toBe(web);
  });

  it('never touches the cookie outside the lock', async () => {
    // Every route that sets, replaces or clears the refresh cookie (auth.routes.ts).
    const cookie =
      /'\/auth\/(token|platform-token|login\/verify|invitations\/accept|telegram-webapp|logout)'/g;
    for (const app of ['web', 'mobile']) {
      const source = await read(`${app}/src/session/session.tsx`);
      const uses = [...source.matchAll(cookie)];
      expect(uses.length).toBeGreaterThanOrEqual(3);
      for (const use of uses) {
        expect(source.slice(Math.max(0, use.index - 260), use.index)).toContain('withCookieLock(');
      }
    }
  });
});
