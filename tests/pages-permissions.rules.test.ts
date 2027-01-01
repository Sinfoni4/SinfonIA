/**
 * A4-1 (docs/consolidamento/A4_PIANO.md): the pages look at what the person may do, never at the
 * role. A role made by the company narrows the base role, so a page that looks at the base role
 * offers what the server then refuses. As on the server (tests/route-permissions.a1.test.ts), the
 * few places that may read a role are listed here, each with its reason.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOTS = ['web/src', 'mobile/src'];

/** A role compared, or read from the person in use. */
const ROLE_CHECK =
  /\brole\s*(?:===|!==)|(?:===|!==)\s*'(?:ADMIN|OPERATOR|MEMBER)'|'(?:ADMIN|OPERATOR|MEMBER)'\s*(?:===|!==)|current\.role\b|\{[^}]*\brole\b[^}]*\}\s*=\s*(?:me|useMe\(\))\.current/;

/** Where a role may be read, how many times and why. */
const ALLOWED: Record<string, { times: number; why: string }> = {
  'web/src/api/client.ts': { times: 2, why: 'the helpers, with a server that sends no scopes' },
  'mobile/src/api/practices.ts': { times: 2, why: 'the same helper in the web app' },
  'web/src/api/practices.ts': { times: 3, why: 'how the author of a comment is called' },
  'web/src/components/Layout.tsx': { times: 1, why: 'the name of the role by the account' },
  'web/src/miniapp/MiniAppScreens.tsx': { times: 1, why: 'the name of the role' },
  'web/src/pages/HomePage.tsx': { times: 1, why: 'the name of the role' },
  'web/src/pages/PeoplePage.tsx': { times: 5, why: 'the roles of the others, to change them' },
  'mobile/src/demo/DemoAssistentePage.tsx': { times: 4, why: 'who speaks in the chat of the demo' },
};

async function sources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
    .map((e) => path.join(e.parentPath, e.name).replaceAll('\\', '/'));
}

describe('the pages follow the permissions (A4-1)', () => {
  it('reads a role only where it is listed', async () => {
    const found: Record<string, number> = {};
    for (const root of ROOTS)
      for (const file of await sources(root)) {
        const lines = (await readFile(file, 'utf8')).split('\n');
        const times = lines.filter((l) => !/^\s*(?:\*|\/\/|\/\*)/.test(l) && ROLE_CHECK.test(l));
        if (times.length > 0) found[file] = times.length;
      }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(ALLOWED).map(([file, { times }]) => [file, times])),
    );
  });

  it.each([
    "const staff = me.current.role !== 'MEMBER';",
    "if (role === 'ADMIN') return null;",
    "enabled: 'OPERATOR' === role,",
    'const { orgId, role } = me.current;',
    'const { role } = useMe().current;',
  ])('notices %s', (line) => {
    expect(ROLE_CHECK.test(line)).toBe(true);
  });
});
