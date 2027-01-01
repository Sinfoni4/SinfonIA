/**
 * A3-4b (docs/consolidamento/A3_PIANO.md): every part of a company the platform may be let read,
 * on companies with a row in every table. Each part is read whole, says nothing of another
 * company, of the people, of files nor of the notes, and leaves every table as it was.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { ACCESS_PARTS, partsOffered } from '../src/core/platform-access/platform-access.service.js';
import { readerOf } from '../src/core/platform-access/platform-sections.js';
import { sectorFeature } from '../src/modules/registry.js';

import { TEST_AUTH_SECRET } from './helpers/auth.js';
import { platformApp, type PlatformApp } from './helpers/platform-app.js';
import { TEST_FACTOR_KEY } from './helpers/second-factor.js';
import { twoOrganizations, type Side } from './helpers/two-organizations.js';

import type { PartReading } from '../src/core/platform-access/platform-sections.js';

const DATABASE_URL = process.env.DATABASE_URL;

/** The parts whose rows open on a page, with the table of the row. */
const PAGES: Record<string, string> = {
  pac: 'pac_campaign',
  calls: 'grant_application',
  winery: 'winery',
};
const pathOf = (part: string) =>
  part === 'practices' || part === 'documents' ? part : `parts/${part.replace(':', '-')}`;

describe('the parts a company may open (A3-4b)', () => {
  it('have each a way to be read, and a page only where said here', () => {
    const own = Object.keys(ACCESS_PARTS).filter((p) => !['practices', 'documents'].includes(p));
    expect(own.filter((p) => !readerOf(p))).toEqual([]);
    expect(own.filter((p) => readerOf(p)?.one).sort()).toEqual(Object.keys(PAGES).sort());
  });

  it('are only those of the sector, with their function on', () => {
    const org = { module: 'agri', enabledFeatures: ['land', 'field_book'], disabledFeatures: [] };
    expect(partsOffered(org)).toEqual([
      'practices',
      'documents',
      'profile',
      'land',
      'sector:field_book',
    ]);
    expect(partsOffered({ ...org, module: 'music' })).toEqual(['practices', 'documents']);
    expect(partsOffered({ ...org, enabledFeatures: [] })).not.toContain('land');
  });
});

describe.runIf(Boolean(DATABASE_URL))('reading the parts of a company (A3-4b)', () => {
  let made: Awaited<ReturnType<typeof twoOrganizations>>;
  let server: PlatformApp;
  let userId: string;
  let bearer: { authorization: string };

  const offered = async (side: Side) =>
    partsOffered(
      await made.prisma.tenant.findUniqueOrThrow({
        where: { id: side.orgId },
        select: { module: true, enabledFeatures: true, disabledFeatures: true },
      }),
    );
  /**
   * The people, the notes and the reasons a row may also have without: written wherever the rules
   * of the database let them be, so that a reading that shows them is seen.
   */
  const fillPeopleAndNotes = async (side: Side) => {
    const written: string[] = [];
    for (const [table, columns] of made.tables) {
      const names = columns.map((c) => c.name);
      if (!names.includes('org_id') || !names.includes('id') || table.startsWith('platform_')) {
        continue;
      }
      for (const { name, type } of columns) {
        const person = type === 'uuid' && name.endsWith('_by');
        const words = type === 'text' && /(^|_)(notes?|reason)$/.test(name);
        if (!person && !words) continue;
        const value = person ? side.adminId : `${side.mark} ${table} ${name}`;
        try {
          const rows = await made.prisma.$executeRawUnsafe(
            `UPDATE "${table}" SET "${name}" = $1::${person ? 'uuid' : 'text'}
              WHERE org_id = $2::uuid AND "${name}" IS NULL`,
            value,
            side.orgId,
          );
          if (rows > 0) written.push(`${table}.${name}`);
        } catch {
          // A rule of the table, or a log nobody changes.
        }
      }
    }
    return written;
  };
  const open = async (side: Side, parts: string[]) =>
    (
      await made.prisma.platformAccess.create({
        data: {
          orgId: side.orgId,
          requestedBy: userId,
          reason: 'dato di prova',
          requestedParts: parts,
          requestedHours: 4,
          answerBy: new Date(Date.now() + 3_600_000),
          status: 'ACTIVE',
          decidedBy: side.adminId,
          decidedAt: new Date(),
          grantedParts: parts,
          validUntil: new Date(Date.now() + 3_600_000),
        },
      })
    ).id;
  const read = (id: string, path: string) =>
    server.call('GET', `/platform/access/${id}/${path}`, bearer);
  const pair = (kind: 'agri' | 'artisan') => made.pairs.find((p) => p.kind === kind)!;

  beforeAll(async () => {
    made = await twoOrganizations(DATABASE_URL!);
    server = await platformApp(
      made.prisma,
      new LoginService(made.prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET, {
        platformFactorKey: TEST_FACTOR_KEY,
      }),
    );
    const person = await made.prisma.user.create({
      data: {
        email: `parti-${randomUUID().slice(0, 8)}@a34.local`,
        platformRole: 'PLATFORM_ADMIN',
      },
    });
    userId = person.id;
    bearer = await server.enter(userId);
  }, 300_000);

  afterAll(async () => {
    await made?.prisma.user.updateMany({ where: { id: userId }, data: { status: 'SUSPENDED' } });
    await server?.close();
    await made?.close();
  });

  it.each(['agri', 'artisan'] as const)(
    'reads every part of the %s company and changes nothing',
    async (kind) => {
      const { owner, stranger } = pair(kind);
      const parts = await offered(owner);
      const id = await open(owner, parts);
      // One entry in each register, with a person and a value no field declares.
      for (const part of parts.filter((p) => p.startsWith('sector:'))) {
        const feature = part.slice(7);
        const kind = sectorFeature(feature)!.records![0];
        const field = kind.fields.find((f) => f.type === 'text')!;
        await made.prisma.sectorRecord.create({
          data: {
            orgId: owner.orgId,
            feature,
            kind: kind.kind,
            title: `${owner.mark} voce notes`,
            createdBy: owner.adminId,
            data: {
              [field.key]: `contenuto di ${feature}`,
              notify: owner.adminId,
              altro: `${owner.mark} voce notes`,
            },
          },
        });
      }
      expect((await fillPeopleAndNotes(owner)).length).toBeGreaterThan(20);
      const before = await made.contents(owner);
      const bodies: Record<string, string> = {};
      for (const part of parts) {
        const paths = [pathOf(part)];
        const table = PAGES[part];
        if (table) paths.push(`${pathOf(part)}/${String(owner.rows.get(table)?.id)}`);
        for (const path of paths) {
          const res = await read(id, path);
          expect(res.statusCode, `${path}: ${res.body.slice(0, 300)}`).toBe(200);
          bodies[path] = res.body;
        }
      }
      const after = await made.contents(owner);
      expect(after.platform_access_view).not.toBe(before.platform_access_view);
      delete after.platform_access_view;
      delete before.platform_access_view;
      expect(after).toEqual(before);

      for (const [path, body] of Object.entries(bodies)) {
        expect(body, path).not.toContain(stranger.mark);
        expect(body, path).not.toContain(owner.adminId);
        expect(body, path).not.toContain('@');
        // A person is written by the first part of their address, which is the mark alone.
        expect(body, path).not.toMatch(new RegExp(`${owner.mark}(?! \\w)`));
        // The setup writes in every text the name of its column.
        const words = [...body.matchAll(new RegExp(`${owner.mark} (\\w+) (\\w+)`, 'g'))];
        const kept = words.map(([, , column]) => column);
        expect(
          kept.filter((c) => /(^|_)(notes?|reason|path|key|email|action|by)$/.test(c)),
          path,
        ).toEqual([]);
      }
      for (const path of Object.keys(bodies).filter((p) => p.startsWith('parts/sector-'))) {
        expect(bodies[path]).toContain(`contenuto di ${path.slice('parts/sector-'.length)}`);
      }
      // The modules are not empty: what was filled is there.
      const full = Object.entries(bodies).filter(([path]) => path.startsWith('parts/'));
      for (const [path, body] of full) {
        const { sections } = (JSON.parse(body) as { data: PartReading }).data;
        const lines = sections.flatMap((s) => [...(s.rows ?? []), ...(s.facts ?? [])]);
        expect(lines.length, path).toBeGreaterThan(0);
      }

      const log = await server.call('GET', `/sinfonia-access/${id}/readings`, owner.headers);
      const lines = log.json<{ data: Array<{ action: string; object: string | null }> }>().data;
      expect(lines).toHaveLength(Object.keys(bodies).length);
      expect(lines.filter((l) => l.action === 'read' && !l.object)).toEqual([]);
    },
    300_000,
  );

  it('opens no page of another company, and no part that was not granted', async () => {
    const { owner, stranger } = pair('agri');
    const id = await open(owner, await offered(owner));
    for (const [part, table] of Object.entries(PAGES)) {
      if (!(await offered(owner)).includes(part)) continue;
      const res = await read(id, `${pathOf(part)}/${String(stranger.rows.get(table)?.id)}`);
      expect(res.statusCode, part).toBe(404);
    }
    const narrow = await open(owner, ['land']);
    for (const part of await offered(owner)) {
      const res = await read(narrow, pathOf(part));
      expect(res.statusCode, part).toBe(part === 'land' ? 200 : 403);
    }
  }, 300_000);

  it('names a practice in another part only when the practices are open too', async () => {
    const { owner } = pair('agri');
    const application = String(owner.rows.get('grant_application')?.id);
    const practice = await made.prisma.practice.findFirstOrThrow({
      where: { tenantId: owner.orgId },
      select: { id: true, payload: true },
    });
    const name = `Pratica collegata ${randomUUID().slice(0, 6)}`;
    await made.prisma.practice.update({
      where: { id: practice.id },
      data: { payload: { ...(practice.payload as object), name } },
    });
    await made.prisma.grantApplication.update({
      where: { id: application },
      data: { practiceId: practice.id },
    });
    const alone = await read(await open(owner, ['calls']), `parts/calls/${application}`);
    const both = await read(
      await open(owner, ['calls', 'practices']),
      `parts/calls/${application}`,
    );
    expect([alone.statusCode, both.statusCode]).toEqual([200, 200]);
    expect(alone.body).not.toContain(name);
    expect(both.body).toContain(name);
  });

  it('reads the year and the quarter asked', async () => {
    const { owner } = pair('agri');
    const id = await open(owner, ['land']);
    const res = await read(id, 'parts/land?year=2025');
    expect(res.json<{ data: PartReading }>().data.choice).toMatchObject({ value: '2025' });
    expect((await read(id, 'parts/land?year=anno')).statusCode).toBe(400);
  });
});
