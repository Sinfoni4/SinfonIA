/**
 * A2-3: the people close to an organization. A collaborator tries every operation on what others
 * of the same company made, and so does who made it, once a collaborator too: the first is
 * stopped and the second is not, so the rule «only their own» is really what stops. The same for
 * an operator, for a delegate in every state of the delegation, and for who has been removed.
 * The operations are read from the server; the rules here are the ones of the approved matrix
 * (docs/consolidamento/A1_MATRICE_ACCESSI.md).
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { UserRepository } from '../src/data/repositories/user.repository.js';
import { issueAuthToken } from '../src/interface/http/auth/token.js';

import { authHeaders, TEST_AUTH_CONFIG } from './helpers/auth.js';
import { extraOf, turnOf, twoOrganizations } from './helpers/two-organizations.js';

import type { Pair, Route, Side } from './helpers/two-organizations.js';

const DATABASE_URL = process.env.DATABASE_URL;
type Headers = { authorization: string };

/** «Propri»: each sees and changes what they made. */
const OWN = new RegExp(
  [
    'practices/:id$',
    'practices/:id/(comments|attachments|checklist)$',
    'practices/:id/comments/:commentId/withdraw',
    'practices/:id/attachments/:attachmentId/(download|validation|expected)',
    'sector/:feature/records/:id',
    'documents/:id/(versions/:version/download|sort)',
    'upload-links',
    'v1/perception/(jobs|drafts)/:id',
    'email-intake/:id/claim',
    'me/channels/:id',
    // The file of an invoice is a document of the archive.
    'excise/invoices/:id/(text|file)',
    'food-safety/readings/:id/(photos|void)',
  ]
    .map((x) => `^\\w+ /((mobile|miniapp)/)?${x}`)
    // Asking for a document, or changing one, is of who manages them.
    .concat('^GET /documents/:id$', '^GET /practices/:id/document-requests$')
    .join('|'),
);
/** «Propri» for everybody but an administrator too: nobody else works on them for them. */
const ONLY_MINE = [
  'POST /email-intake/:id/claim',
  'POST /email-intake/:id/discard',
  'POST /me/channels/:id/revoke',
  'POST /practices/:id/attachments',
];
/** «Legge»: the modules a collaborator reads whole, and the lists of names the registers use. */
const SHARED =
  /^GET \/(winery|waste|pac|land|excise|calls|grant-applications|communications|products|operators|equipment)(\/|$)|^GET \/food-safety(\/lots|\/points\/:id\/history|\/readings|\/non-conformities)?$/;
/** The plots and the products to choose from, next to one's own entries. */
const CHOICES = /^GET \/((mobile|miniapp)\/)?sector\/:feature\/records$/;
/** What a collaborator writes without touching what others made. */
const NEW_OF_THEIRS =
  /^(POST|PUT) \/(documents|practices|practices\/export|exports\/file|assistance\/requests|ai\/execute|upload-links|me\/channels\/link|me\/notice-channel|v1\/perception\/(jobs|media\/quality-check)|((mobile|miniapp)\/)?sector\/:feature\/records)$|\/verify$/;
/** Of an administrator: an operator is refused. */
const ADMIN_ONLY =
  /^\w+ \/(sinfonia-access|usage|roles|organization(?!\/(logo|appearance)$)|network\/member|memberships|members|audit|grants$|grants\/(issued|grantee|work-dashboard\/workloads))|^(POST|DELETE) \/(organization\/logo|excise\/declarations)$|packages\/:packageId\/approve$|^POST \/sector\/:feature\/(closures(\/reopen)?|records\/:id\/(approve|send-back))$/;
/** Refused to an operator for a reason that is not their role. */
const NOT_NOW: Record<string, string> = {
  'POST /communications/:id/replies': 'only a member company answers its network',
  'POST /pac/campaign-requests/:id/close': 'only who opened the request closes it',
};
/** The part of the company a delegation opens, by the first word after it. */
const PARTS: Record<string, string> = {
  practices: 'practices',
  modules: 'practices',
  export: 'practices',
  documents: 'documents',
  profile: 'profile',
  land: 'land',
  pac: 'pac',
  calls: 'calls',
  'grant-applications': 'calls',
  waste: 'waste',
  'food-safety': 'food_safety',
  winery: 'winery',
  excise: 'excise_refund',
  sector: 'sector:field_book',
  products: 'sector:field_book',
  operators: 'sector:field_book',
  equipment: 'sector:field_book',
};

describe.runIf(Boolean(DATABASE_URL))('the people close to an organization (A2-3)', () => {
  let made: Awaited<ReturnType<typeof twoOrganizations>>;
  const colleagues = new Map<Side, { id: string; headers: Headers }>();
  const staff = new Map<Side, { id: string; headers: Headers }>();

  beforeAll(async () => {
    made = await twoOrganizations(DATABASE_URL!);
    const users = new UserRepository(made.prisma);
    for (const { owner } of made.pairs) {
      for (const [role, people] of [
        ['MEMBER', colleagues],
        ['OPERATOR', staff],
      ] as const) {
        const person = await users.createUser(owner.orgId, {
          email: `${role.toLowerCase()}-${randomUUID()}@a2.local`,
          role,
        });
        people.set(owner, {
          id: person.id,
          headers: authHeaders(owner.orgId, person.id, role),
        });
      }
    }
  }, 120_000);

  afterAll(async () => {
    await made?.close();
  });

  const ordered = (routes: Route[]) =>
    [...routes].sort((a, b) => turnOf(a) - turnOf(b) || b.url.localeCompare(a.url));
  // The session of who tries must last until the end.
  const inside = () =>
    ordered(made.routes).filter(
      (r) => !r.url.startsWith('/grants/:') && r.url !== '/auth/logout-all',
    );
  /** The name of the company is no secret for who works there, nor is their own address. */
  const shows = (side: Side, body: string) => body.replaceAll(`${side.mark} ditta`, '');

  it('lets a collaborator reach only what the matrix says', async () => {
    const { prisma, pairs, nameOf, withObject, send, refused, contents, say } = made;
    const objects = new Set(withObject().map(nameOf));
    let before: Array<Record<string, string>> = [];
    const wrong: string[] = [];
    const stopped = new Set<string>();
    for (const r of inside()) {
      // Reading comes first and may leave a mark of its own, such as a message already read.
      if (before.length === 0 && r.method !== 'GET')
        before = await Promise.all(pairs.map((p) => contents(p.owner, false)));
      const name = nameOf(r);
      let all = true;
      for (const { kind, owner } of pairs) {
        const got = await send(r, owner, owner, colleagues.get(owner)!.headers, extraOf(r));
        if (refused(got)) continue;
        all = false;
        const ok =
          r.method === 'GET'
            ? !objects.has(name) || SHARED.test(name)
            : NEW_OF_THEIRS.test(name) || got.status === 415;
        if (!ok) wrong.push(`${kind}: ${name}: ${say(got)}`);
        const seen = shows(owner, got.answer.body).includes(owner.mark);
        if (seen && r.method === 'GET' && !SHARED.test(name) && !CHOICES.test(name))
          wrong.push(`${kind}: ${name}: shows what others made`);
        if (CHOICES.test(name)) {
          const { data } = got.answer.json<{ data: { items?: unknown[]; records?: unknown[] } }>();
          const entries = data.items ?? data.records;
          if (entries?.length !== 0) wrong.push(`${kind}: ${name}: lists the entries of others`);
        }
      }
      if (all && objects.has(name)) stopped.add(name);
    }
    expect(wrong).toEqual([]);
    expect(await Promise.all(pairs.map((p) => contents(p.owner, false)))).toEqual(before);

    // Who made the objects, a collaborator now: the same requests go through for their own.
    for (const { stranger } of pairs) {
      await prisma.membership.updateMany({
        where: { orgId: stranger.orgId, userId: stranger.adminId },
        data: { role: 'MEMBER' },
      });
    }
    const lost: string[] = [];
    const more: string[] = [];
    let own = 0;
    for (const r of inside().filter((x) => stopped.has(nameOf(x)))) {
      const got = [];
      for (const { stranger } of pairs) got.push(await send(r, stranger, stranger));
      const reached = got.some((a) => !refused(a));
      const theirs = OWN.test(nameOf(r)) && !ADMIN_ONLY.test(nameOf(r));
      if (reached) own += 1;
      if (reached && !theirs) more.push(nameOf(r));
      if (!reached && theirs) lost.push(`${nameOf(r)}: ${got.map(say).join(' | ')}`);
    }
    expect(more).toEqual([]);
    expect(lost).toEqual([]);
    expect(own).toBeGreaterThan(40);
  }, 300_000);

  it('lets a collaborator record only the controls given to them', async () => {
    const { app, prisma, pairs } = made;
    const { owner } = pairs[0];
    const colleague = colleagues.get(owner)!;
    const added = await app.inject({
      method: 'POST',
      url: '/food-safety/points',
      headers: owner.headers,
      payload: {
        establishmentId: owner.rows.get('food_establishment')?.id,
        name: 'Cella (dato di prova)',
        kind: 'TEMPERATURE',
        frequency: 'SHIFT',
        minValue: '0',
        maxValue: '8',
        unit: '°C',
      },
    });
    expect(added.statusCode, added.body).toBe(201);
    const point = added.json<{ data: { id: string } }>().data.id;
    const record = () =>
      app.inject({
        method: 'POST',
        url: '/food-safety/readings',
        headers: colleague.headers,
        payload: { pointId: point, value: '4' },
      });
    const readings = async () =>
      (
        await app.inject({ url: '/food-safety/readings', headers: colleague.headers })
      ).body.includes(point);
    expect((await record()).statusCode).toBe(403);
    expect(await readings()).toBe(false);
    await prisma.foodControlPoint.update({
      where: { id: point },
      data: { assigneeId: colleague.id },
    });
    const given = await record();
    expect(given.statusCode, given.body).toBe(201);
    expect(await readings()).toBe(true);
  });

  it('shows confidential documents to administrators only', async () => {
    const { app, prisma, pairs } = made;
    for (const { owner } of pairs) {
      const id = String(owner.rows.get('company_document')?.id);
      await prisma.companyDocument.update({ where: { id }, data: { visibility: 'ADMINS' } });
      for (const [headers, status] of [
        [owner.headers, 200],
        [staff.get(owner)!.headers, 404],
        [colleagues.get(owner)!.headers, 404],
        [owner.friend, 404],
      ] as const) {
        const grant = headers === owner.friend;
        const base = grant ? `/grants/${String(owner.rows.get('access_grant')?.id)}` : '';
        for (const url of [`/documents/${id}`, `/documents/${id}/versions/1/download`]) {
          const got = await app.inject({ url: base + url, headers });
          expect(got.statusCode, `${url} ${got.body.slice(0, 200)}`).toBe(status);
        }
        const list = await app.inject({ url: `${base}/documents`, headers });
        expect(list.statusCode).toBe(200);
        expect(list.body.includes(id)).toBe(status === 200);
      }
      await prisma.companyDocument.update({ where: { id }, data: { visibility: 'ORGANIZATION' } });
    }
  });

  const GRANT = 'SELECT id FROM access_grant WHERE grantor_org_id = $1::uuid';
  const NOBODY: Array<[state: string, sql: string, back: string]> = [
    ['revoked', "status = 'REVOKED', revoked_at = now()", "status = 'ACTIVE', revoked_at = NULL"],
    ['suspended', "status = 'SUSPENDED'", "status = 'ACTIVE'"],
    ['expired', "valid_until = now() - interval '1 second'", "valid_until = '2099-01-01'"],
    ['not begun', "valid_from = now() + interval '1 day'", "valid_from = '2026-01-01'"],
  ];
  const delegated = () =>
    ordered(made.routes).filter(
      (r) => r.url.startsWith('/grants/:') && r.permission === 'grant.use',
    );
  const partOf = (r: Route) => PARTS[r.url.split('/')[3] ?? ''];
  /** The operations that answer a delegate, and whether anything changed meanwhile. */
  const reachedBy = async (
    routes: Route[],
    headersOf: (p: Pair) => Headers,
    instead: (p: Pair) => Record<string, string> = () => ({}),
  ) => {
    const { contents, nameOf, send, refused } = made;
    // Together these two have every part of a company; a network gives none of its own.
    const pairs = made.pairs.filter((p) => p.kind !== 'network');
    const before = await Promise.all(pairs.map((p) => contents(p.owner)));
    const open = new Set<string>();
    for (const r of routes) {
      for (const p of pairs) {
        const got = await send(r, p.owner, p.owner, headersOf(p), extraOf(r), instead(p));
        if (!refused(got)) open.add(`${nameOf(r)}: ${got.status} ${got.code}`);
      }
    }
    const after = await Promise.all(pairs.map((p) => contents(p.owner)));
    return { open: [...open], changed: JSON.stringify(after) !== JSON.stringify(before) };
  };
  const onGrants = async (set: string) => {
    for (const { owner } of made.pairs)
      await made.prisma.$executeRawUnsafe(
        `UPDATE access_grant SET ${set} WHERE id IN (${GRANT})`,
        owner.orgId,
      );
  };
  const onEach = async (sql: string, of: (side: Side) => string) => {
    for (const { owner } of made.pairs) await made.prisma.$executeRawUnsafe(sql, of(owner));
  };

  it('knows the part of the company behind every operation of a delegate', () => {
    expect(delegated().length).toBeGreaterThan(250);
    const parts = delegated().filter((r) => !/^\/grants\/:\w+\/beneficiaries/.test(r.url));
    expect(parts.filter((r) => !partOf(r)).map(made.nameOf)).toEqual([]);
  });

  it('opens nothing to a delegate when the delegation is not in force', async () => {
    const work = delegated();
    const nothing = { open: [], changed: false };
    for (const [state, sql, back] of NOBODY) {
      await onGrants(sql);
      expect({ state, ...(await reachedBy(work, (p) => p.owner.friend)) }).toEqual({
        state,
        ...nothing,
      });
      // Not even in the lists of who had it.
      for (const r of made.routes.filter(
        (x) => x.method === 'GET' && !x.url.includes('/:') && x.url !== '/grants/received',
      )) {
        const { owner } = made.pairs[0];
        const got = await made.send(r, owner, owner, owner.friend, extraOf(r));
        const body = got.status < 400 ? got.answer.body : '';
        expect(body.includes(owner.mark), `${state}: ${r.url}: ${body.slice(0, 300)}`).toBe(false);
      }
      await onGrants(back);
    }
  }, 600_000);

  it('opens nothing through a delegation of a company closed, or without the person', async () => {
    const work = delegated();
    const nothing = { open: [], changed: false };
    const org = (s: Side) => s.orgId;
    const grant = (s: Side) => String(s.rows.get('access_grant')?.id);
    const cases: Array<[string, string, string, (s: Side) => string]> = [
      [
        'company suspended',
        "UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1::uuid",
        "UPDATE tenant SET status = 'ACTIVE' WHERE id = $1::uuid",
        org,
      ],
      [
        'delegations off',
        "UPDATE tenant SET disabled_features = '{delegations}' WHERE id = $1::uuid",
        "UPDATE tenant SET disabled_features = '{}' WHERE id = $1::uuid",
        org,
      ],
      ...(['PROPOSED', 'REVOKED'] as const).map(
        (status): [string, string, string, (s: Side) => string] => [
          `person ${status}`,
          `UPDATE access_grant_beneficiary SET status = '${status}' WHERE grant_id = $1::uuid`,
          "UPDATE access_grant_beneficiary SET status = 'ACTIVE' WHERE grant_id = $1::uuid",
          grant,
        ],
      ),
    ];
    for (const [state, sql, back, of] of cases) {
      await onEach(sql, of);
      const got = await reachedBy(work, (p) => p.owner.friend);
      await onEach(back, of);
      expect({ state, ...got }).toEqual({ state, ...nothing });
    }
    // Somebody else of the same office, whom the company never approved.
    const users = new UserRepository(made.prisma);
    const others = new Map<Side, Headers>();
    for (const { owner } of made.pairs) {
      const office = String(owner.rows.get('access_grant')?.grantee_org_id);
      const person = await users.createUser(office, {
        email: `altro-${randomUUID()}@a2.local`,
        role: 'OPERATOR',
      });
      others.set(owner, authHeaders(office, person.id, 'OPERATOR'));
    }
    expect(await reachedBy(work, (p) => others.get(p.owner)!)).toEqual(nothing);
  }, 600_000);

  it('opens to a delegate only the part of the company in the delegation', async () => {
    const parts = [...new Set(Object.values(PARTS))];
    const reads = delegated().filter((r) => partOf(r) && r.method === 'GET');
    const writes = delegated().filter((r) => partOf(r) && r.method !== 'GET');
    for (const part of parts.filter((x) => x !== 'practices')) {
      await onGrants(`scope = '{"types": ["practices", "${part}"]}'`);
      // The profile says which calls may suit the company, without its applications.
      const alsoIn = (r: Route) =>
        part === 'profile' && made.nameOf(r) === 'GET /grants/:grantId/calls';
      const outside = (r: Route) => partOf(r) !== part && partOf(r) !== 'practices' && !alsoIn(r);
      const other = await reachedBy([...reads, ...writes].filter(outside), (p) => p.owner.friend);
      expect({ part, ...other }).toEqual({ part, open: [], changed: false });
      const inPart = reads.filter((r) => partOf(r) === part);
      const { open } = await reachedBy(inPart, (p) => p.owner.friend);
      expect(open.length, `${part} opens nothing at all`).toBeGreaterThan(0);
    }
    await onGrants(`scope = '${JSON.stringify({ types: parts })}'`);
  }, 600_000);

  it('lets a delegate who may only read change and take away nothing', async () => {
    await onGrants("operations = '{READ}'");
    const work = delegated();
    const writes = work.filter((r) => r.method !== 'GET' && !/\/verify$/.test(r.url));
    const wrote = await reachedBy(writes, (p) => p.owner.friend);
    const taken = await reachedBy(
      work.filter((r) => /\/export$/.test(r.url)),
      (p) => p.owner.friend,
    );
    const { open } = await reachedBy(
      work.filter((r) => r.method === 'GET'),
      (p) => p.owner.friend,
    );
    await onGrants("operations = '{READ,CREATE,UPDATE,EXPORT}'");
    expect(wrote).toEqual({ open: [], changed: false });
    expect(taken.open).toEqual([]);
    expect(open.length).toBeGreaterThan(60);
  }, 600_000);

  it('never mixes two companies that gave a delegation to the same person', async () => {
    // The delegate of the second company gets the first one too, but asks through the second.
    const { prisma, pairs } = made;
    for (const { owner, stranger } of pairs) {
      const office = String(stranger.rows.get('access_grant')?.grantee_org_id);
      const person = String(stranger.rows.get('access_grant_beneficiary')?.user_id);
      await prisma.accessGrant.create({
        data: {
          grantorOrgId: owner.orgId,
          granteeType: 'ORGANIZATION',
          granteeOrgId: office,
          operations: ['READ', 'CREATE', 'UPDATE', 'EXPORT'],
          scope: { types: [...new Set(Object.values(PARTS))] },
          validFrom: new Date('2026-01-01'),
          validUntil: new Date('2099-01-01'),
          createdBy: owner.adminId,
          beneficiaries: { create: { userId: person, status: 'ACTIVE' } },
        },
      });
    }
    const objects = delegated().filter((r) => /\/:.*\/:(?!feature|campaign|version\b)/.test(r.url));
    expect(objects.length).toBeGreaterThan(150);
    const second = (p: Pair) => String(p.stranger.rows.get('access_grant')?.id);
    const got = await reachedBy(
      objects,
      (p) => p.stranger.friend,
      (p) => ({ grantId: second(p), id: second(p) }),
    );
    expect(got).toEqual({ open: [], changed: false });
  }, 300_000);

  it('stops at once who is removed, even with the session still open', async () => {
    const { app, prisma, pairs, contents, nameOf, routes, send } = made;
    const { owner } = pairs[0];
    const session = await prisma.session.create({
      data: {
        userId: owner.adminId,
        authVersion: 0,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date('2099-01-01'),
      },
    });
    const token = issueAuthToken(
      { tenantId: owner.orgId, userId: owner.adminId, role: 'ADMIN', sessionId: session.id },
      TEST_AUTH_CONFIG,
    );
    const headers = { authorization: `Bearer ${token}` };
    const inForce = async () => (await app.inject({ url: '/auth/me', headers })).statusCode;
    const [who, org] = [owner.adminId, owner.orgId];
    const cases: Array<[string, string, string, string]> = [
      [
        'removed from the company',
        "UPDATE membership SET status = 'REVOKED' WHERE user_id = $1::uuid",
        "UPDATE membership SET status = 'ACTIVE' WHERE user_id = $1::uuid",
        who,
      ],
      [
        'suspended in the company',
        "UPDATE membership SET status = 'SUSPENDED' WHERE user_id = $1::uuid",
        "UPDATE membership SET status = 'ACTIVE' WHERE user_id = $1::uuid",
        who,
      ],
      [
        'account disabled',
        `UPDATE "user" SET status = 'DISABLED' WHERE id = $1::uuid`,
        `UPDATE "user" SET status = 'ACTIVE' WHERE id = $1::uuid`,
        who,
      ],
      [
        'company suspended',
        "UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1::uuid",
        "UPDATE tenant SET status = 'ACTIVE' WHERE id = $1::uuid",
        org,
      ],
      [
        'all sessions closed',
        `UPDATE "user" SET auth_version = auth_version + 1 WHERE id = $1::uuid`,
        `UPDATE "user" SET auth_version = auth_version - 1 WHERE id = $1::uuid`,
        who,
      ],
      [
        'this session closed',
        'UPDATE session SET revoked_at = now() WHERE id = $1::uuid',
        'UPDATE session SET revoked_at = NULL WHERE id = $1::uuid',
        session.id,
      ],
      [
        'session expired',
        'UPDATE session SET expires_at = now() WHERE id = $1::uuid',
        "UPDATE session SET expires_at = '2099-01-01' WHERE id = $1::uuid",
        session.id,
      ],
    ];
    expect(routes.length).toBeGreaterThan(600);
    for (const [state, sql, back, id] of cases) {
      expect(await inForce()).toBe(200);
      await prisma.$executeRawUnsafe(sql, id);
      const before = await contents(owner);
      const open: string[] = [];
      for (const r of routes) {
        const got = await send(r, owner, owner, headers, extraOf(r));
        if (got.status !== 401) open.push(`${nameOf(r)}: ${got.status}`);
      }
      const after = await contents(owner);
      await prisma.$executeRawUnsafe(back, id);
      expect({ state, open }).toEqual({ state, open: [] });
      expect(after).toEqual(before);
    }
  }, 600_000);

  it('gives a new role from the next request, whatever the token says', async () => {
    const { app, prisma, pairs } = made;
    const { owner } = pairs[0];
    const read = async (url: string) =>
      (await app.inject({ url, headers: owner.headers })).statusCode;
    const role = (to: 'ADMIN' | 'MEMBER') =>
      prisma.membership.updateMany({
        where: { orgId: owner.orgId, userId: owner.adminId },
        data: { role: to },
      });
    expect([await read('/members'), await read('/network/stats')]).toEqual([200, 403]);
    await role('MEMBER');
    expect([await read('/members'), await read('/dashboard/pending')]).toEqual([403, 403]);
    await role('ADMIN');
    expect([await read('/members'), await read('/dashboard/pending')]).toEqual([200, 200]);
  });

  // Last: an operator may end most objects of the company.
  it('lets an operator do all but what is of an administrator', async () => {
    const { pairs, nameOf, send, refused, say } = made;
    const more: string[] = [];
    const less: string[] = [];
    for (const r of inside()) {
      const name = nameOf(r);
      const got = [];
      for (const { owner } of pairs)
        got.push(await send(r, owner, owner, staff.get(owner)!.headers, extraOf(r)));
      const reached = got.some((a) => !refused(a));
      const mayNot = ADMIN_ONLY.test(name) || ONLY_MINE.includes(name);
      if (reached && mayNot) more.push(`${name}: ${got.map(say).join(' | ')}`);
      if (!reached && !mayNot && !(name in NOT_NOW))
        less.push(`${name}: ${got.map(say).join(' | ')}`);
    }
    expect(more).toEqual([]);
    expect(less).toEqual([]);
  }, 300_000);
});
