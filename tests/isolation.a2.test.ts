/**
 * A2-1: nobody reaches the data of another organization. An organization has a real object of
 * every kind; the administrator of another one, with the same modules, tries every route that has
 * an id in its address, then reads every list, summary and export. The routes and the tables are
 * read from the server and the database: a new one without its object here fails.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DocumentWorker } from '../src/ai/ocr/document-worker.js';

import { addressOf, extraOf, turnOf, twoOrganizations } from './helpers/two-organizations.js';
import { unzip } from './helpers/unzip.js';

const DATABASE_URL = process.env.DATABASE_URL;

/** They show something of another organization on purpose. */
const ON_PURPOSE: Record<string, string> = {
  'GET /grants/grantee/:orgId': 'the name of who one is about to delegate, from the code they gave',
};
/** Reads that cannot answer with the data of the setup, and where the same data are tried. */
const NO_ANSWER: Record<string, string> = {
  'GET /excise/refund/export': 'needs published rates; the same data are in GET /excise/refund',
  'GET /excise/invoices/:id/text':
    'needs a real XML; the same file is in GET /excise/invoices/:id/file',
};
/** Refused for what they are, before looking for the object. */
const NOT_FOR_THEM = /(^|_)OFF$|^FORBIDDEN$|NOT_PUBLISHER$/;
/** The text of an answer: what is inside a PDF, a workbook or an archive too. */
async function readable(body: Buffer, worker: DocumentWorker): Promise<string> {
  const kind = body.subarray(0, 4).toString('latin1');
  if (kind === '%PDF') {
    // The files of the setup are only a line of text, not a whole PDF.
    const plain = body.toString('latin1');
    if (body.length < 200) return plain;
    const read = await worker.extract(body, { maxPages: 50, minTextChars: 0 });
    return plain + JSON.stringify(read).replace(/\\n|\s/g, '');
  }
  if (kind.startsWith('PK')) {
    return unzip(body)
      .map(({ name, content }) => name + content.toString('utf8'))
      .join(' ');
  }
  return body.toString('utf8');
}

describe.runIf(Boolean(DATABASE_URL))('the data of another organization (A2-1)', () => {
  let made: Awaited<ReturnType<typeof twoOrganizations>>;

  beforeAll(async () => {
    made = await twoOrganizations(DATABASE_URL!);
  }, 120_000);

  afterAll(async () => {
    await made?.close();
  });

  it('knows the object behind every id in an address', () => {
    const { pairs, withObject } = made;
    expect(withObject().length).toBeGreaterThan(500);
    const unknown = withObject().flatMap((r) => addressOf(r, pairs[0].owner).unknown ?? []);
    // A new kind of object goes in OBJECTS, so the tests below try it.
    expect(unknown).toEqual([]);
  });

  it('refuses every operation on an object of another organization', async () => {
    const { pairs, contents, withObject, nameOf, send, refused, say } = made;
    const before = await Promise.all(pairs.map((p) => contents(p.owner)));
    const open: string[] = [];
    for (const r of withObject()) {
      if (nameOf(r) in ON_PURPOSE) continue;
      for (const p of pairs) {
        const got = await send(r, p.owner, p.stranger);
        if (!refused(got)) open.push(`${p.kind}: ${nameOf(r)}: ${say(got)}`);
        else if (got.answer.body.includes(p.owner.mark)) open.push(`${nameOf(r)}: names it`);
      }
    }
    expect(open).toEqual([]);
    // Refused, and nothing written on the way.
    expect(await Promise.all(pairs.map((p) => contents(p.owner)))).toEqual(before);
  }, 300_000);

  it('never shows the data of another organization in lists, searches and exports', async () => {
    const { pairs, routes, nameOf, send } = made;
    const reads = routes.filter((r) => r.method === 'GET');
    expect(reads.length).toBeGreaterThan(150);
    const worker = new DocumentWorker();
    const leaks: string[] = [];
    let own = 0;
    const closed: string[] = [];
    for (const r of reads) {
      let seenOnce = false;
      for (const p of pairs) {
        // Also looking for the other organization by name, where a list can be searched.
        const headers = r.url.startsWith('/grants/') ? p.stranger.friend : p.stranger.headers;
        for (const start of [extraOf(r) ?? {}, { ...extraOf(r), q: p.owner.mark }]) {
          const got = await send(r, p.stranger, p.stranger, headers, start);
          if (got.status >= 400) continue;
          seenOnce = true;
          const text = await readable(got.answer.rawPayload, worker);
          if (text.includes(p.stranger.mark)) own += 1;
          for (const other of pairs.map((x) => x.owner)) {
            const seen = [other.mark, ...other.ids].filter((secret) => text.includes(secret));
            // A search repeats what was looked for.
            const asked = 'q' in start && seen.length === 1 && seen[0] === p.owner.mark;
            if (seen.length > 0 && !asked)
              leaks.push(`${p.kind}: ${nameOf(r)}: ${seen.join(', ')}`);
          }
        }
      }
      if (!seenOnce) closed.push(nameOf(r));
    }
    await worker.terminate();
    expect(leaks).toEqual([]);
    // A read that never answers proves nothing: it is fixed in the setup, or written above.
    expect(
      closed.map((c) => c.replace('/grants/:grantId', '')).filter((c) => !(c in NO_ANSWER)),
    ).toEqual([]);
    // Without this, lists that show nothing to anybody would pass the test above.
    expect(own).toBeGreaterThan(150);
  }, 300_000);

  it('lets who has the right reach the same objects with the same requests', async () => {
    const { pairs, withObject, nameOf, send, say } = made;
    const lost: string[] = [];
    for (const r of withObject().sort(
      (a, b) => turnOf(a) - turnOf(b) || b.url.localeCompare(a.url),
    )) {
      const got: string[] = [];
      let reached = false;
      // A delegate works on the second organization: what ends an object would leave none for them.
      const delegated = r.url.startsWith('/grants/:');
      for (const p of pairs) {
        const aim = delegated ? p.stranger : p.owner;
        const tries = [aim.headers, ...(delegated ? [aim.friend] : [])];
        for (const headers of tries) {
          const a = await send(r, aim, aim, headers);
          reached ||= a.status !== 404 && !(a.status === 403 && NOT_FOR_THEM.test(a.code));
          got.push(say(a));
          if (reached) break;
        }
        if (reached) break;
      }
      if (!reached) lost.push(`${nameOf(r)}: ${got.join(' | ')}`);
    }
    expect(lost).toEqual([]);
  }, 300_000);
});
