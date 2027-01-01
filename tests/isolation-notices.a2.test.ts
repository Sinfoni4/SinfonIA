/**
 * A2-4: who receives the notices. Every kind of notice is made for real objects of a company
 * where an administrator, an operator, collaborators, a delegate and people of elsewhere all have
 * a chat linked: it reaches exactly the people it is for. The kinds are read from the code, so a
 * new one without its line here fails.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { UserRepository } from '../src/data/repositories/user.repository.js';

import { twoOrganizations } from './helpers/two-organizations.js';

import type { Pair, Side } from './helpers/two-organizations.js';
import type {
  ChatNotifier,
  OutboxChannels,
  OutboxEventHandler,
} from '../src/core/outbox/outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { PrismaLike } from '../src/data/types/prisma.js';

const DATABASE_URL = process.env.DATABASE_URL;

type Who = 'admin' | 'operator' | 'colleague' | 'delegate';
type People = Record<string, string>;
type Notice = {
  /** Where the module is on. */
  kind?: Pair['kind'];
  /** Puts the object in the state the notice speaks of; $1 is the company. */
  sql?: (people: People) => string[];
  payload: (id: (table: string) => string, people: People) => Record<string, unknown>;
  /** The organization the notice belongs to: the company, or the one of its delegate. */
  of?: 'delegate';
  to: Who[];
};

const DUE = '2026-01-10';
const NOTICES: Record<string, Notice> = {
  PRACTICE_STATUS_CHANGED: {
    payload: (id, p) => ({
      practiceId: id('practice'),
      userId: p.colleague,
      from: 'DRAFT',
      to: 'VALIDATED',
    }),
    to: ['colleague'],
  },
  PRACTICE_ASSIGNED: {
    sql: (p) => [`UPDATE practice SET assigned_to = '${p.operator}' WHERE tenant_id = $1::uuid`],
    payload: (id, p) => ({ practiceId: id('practice'), userId: p.operator }),
    to: ['operator'],
  },
  PRACTICE_HOLDER_SET: {
    payload: (id, p) => ({ practiceId: id('practice'), userId: p.colleague }),
    to: ['colleague'],
  },
  ATTACHMENT_REJECTED: {
    sql: () => ['UPDATE practice_attachment SET rejected_at = now() WHERE tenant_id = $1::uuid'],
    payload: (id, p) => ({
      practiceId: id('practice'),
      attachmentId: id('practice_attachment'),
      userId: p.colleague,
    }),
    to: ['colleague'],
  },
  ATTACHMENT_READ: {
    payload: (id, p) => ({
      attachmentId: id('practice_attachment'),
      userId: p.colleague,
      outcome: 'COMPLETED',
    }),
    to: ['colleague'],
  },
  DOCUMENT_REQUESTED: {
    payload: (id, p) => ({ requestId: id('document_request'), userId: p.colleague }),
    to: ['colleague'],
  },
  DOCUMENT_REQUEST_DUE: {
    sql: () => [`UPDATE document_request SET due_date = '${DUE}' WHERE tenant_id = $1::uuid`],
    payload: (id, p) => ({ requestId: id('document_request'), userId: p.colleague, kind: 'due' }),
    to: ['colleague'],
  },
  ASSISTANCE_REQUESTED: {
    payload: (id) => ({ requestId: id('assistance_request') }),
    to: ['admin', 'operator'],
  },
  ASSISTANCE_UPDATED: {
    payload: (id, p) => ({
      requestId: id('assistance_request'),
      userId: p.colleague,
      action: 'take',
    }),
    to: ['colleague'],
  },
  GRANT_EXPIRING: {
    payload: (id) => ({ grantId: id('access_grant'), validUntil: '2099-01-01T00:00:00.000Z' }),
    to: ['admin'],
  },
  ADMINISTRATOR_NAMED: {
    payload: (id) => ({ invitationId: id('invitation'), step: 'invited' }),
    to: ['admin'],
  },
  PLATFORM_ACCESS: {
    // Asked by somebody else than the administrator, who is the one to answer.
    sql: (p) => [
      `UPDATE platform_access SET requested_by = '${p.delegate}' WHERE org_id = $1::uuid`,
    ],
    payload: (id) => ({ accessId: id('platform_access'), step: 'requested' }),
    to: ['admin'],
  },
  USAGE_QUOTA_REACHED: {
    payload: () => ({ kind: 'OCR_PAGES', period: '2026-06', threshold: 80, used: 8, quota: 10 }),
    to: ['admin'],
  },
  GRANT_CALL_PUBLISHED: {
    payload: (id) => ({ callId: id('grant_call'), title: 'Bando', closesOn: null }),
    to: ['admin'],
  },
  GRANT_APPLICATION_STATE: {
    payload: (id) => ({ applicationId: id('grant_application'), to: 'SUBMITTED' }),
    to: ['admin'],
  },
  PAC_CHECKLIST_CHANGED: {
    payload: (id) => ({
      campaignId: id('pac_campaign'),
      year: 2026,
      added: [],
      removed: [],
      changed: [],
    }),
    to: ['admin'],
  },
  PAC_REQUEST_OPENED: {
    payload: (id) => ({ requestId: id('pac_campaign_request') }),
    to: ['admin'],
  },
  PAC_REQUEST_DUE: {
    sql: () => [`UPDATE pac_campaign_request SET due_date = '${DUE}' WHERE org_id = $1::uuid`],
    payload: (id) => ({ requestId: id('pac_campaign_request'), kind: 'due' }),
    to: ['admin'],
  },
  PAC_CASE_OPENED: {
    payload: (id) => ({ caseId: id('pac_anomaly_case') }),
    to: ['admin'],
  },
  PAC_CASE_ASSIGNED: {
    sql: (p) => [
      `UPDATE pac_anomaly_case SET assignee_id = '${p.operator}' WHERE org_id = $1::uuid`,
    ],
    payload: (id, p) => ({ caseId: id('pac_anomaly_case'), userId: p.operator }),
    to: ['operator'],
  },
  EXCISE_INVOICES_TO_REVIEW: {
    kind: 'artisan',
    payload: () => ({ toReview: 1, fresh: 1 }),
    to: ['admin', 'delegate'],
  },
  EXCISE_KM_REQUEST: {
    kind: 'artisan',
    payload: () => ({ quarter: '2026-Q2', missingKm: ['X'], toConfirm: [] }),
    to: ['admin'],
  },
  FOOD_NC_OPENED: {
    payload: (id, p) => ({ ncId: id('food_non_conformity'), userId: p.admin }),
    to: ['admin', 'colleague'],
  },
  FOOD_NC_CLOSED: {
    payload: (id, p) => ({ ncId: id('food_non_conformity'), userId: p.admin }),
    to: ['admin', 'colleague'],
  },
  FOOD_READINGS_MISSED: {
    payload: (id) => ({ missedIds: [id('food_missed_reading')] }),
    to: ['admin', 'colleague'],
  },
  FOOD_RECALL_OPENED: {
    payload: (id, p) => ({ recallId: id('food_recall'), userId: p.admin }),
    to: ['admin'],
  },
  FOOD_RECALL_CLOSED: {
    payload: (id, p) => ({ recallId: id('food_recall'), userId: p.admin }),
    to: ['admin'],
  },
  COMMUNICATION_SENT: {
    payload: (id) => ({ communicationId: id('communication'), orgId: id('tenant') }),
    to: ['admin'],
  },
  COMMUNICATION_REPLIED: {
    payload: (id) => ({
      communicationId: id('communication'),
      replyId: id('communication_reply'),
    }),
    to: ['admin'],
  },
  PRACTICE_EXPORT_GENERATED: {
    // Chosen by the administrator, and by who may no longer have it.
    sql: () => ['UPDATE membership SET scheduled_export_since = now() WHERE org_id = $1::uuid'],
    payload: () => ({ title: 'Export', csv: 'a;b', practiceCount: 1 }),
    to: ['admin'],
  },
  COMPLIANCE_DEADLINE_REMINDER: {
    payload: (id, p) => ({
      deadlineId: id('compliance_deadline'),
      category: 'DURC',
      title: 'Scadenza',
      dueDate: DUE,
      daysLeft: -1,
      thresholdDays: -1,
      userId: p.colleague,
    }),
    to: ['admin', 'colleague'],
  },
  // To who asked, in the organization they work for.
  DOCUMENT_REQUEST_FULFILLED: {
    of: 'delegate',
    sql: (p) => [
      `UPDATE document_request SET status = 'FULFILLED', requester_org_id = '${p.delegateOrg}',
         requested_by = '${p.delegate}', grant_id = '${p.grant}' WHERE tenant_id = $1::uuid`,
    ],
    payload: (id, p) => ({ requestId: id('document_request'), userId: p.delegate }),
    to: ['delegate'],
  },
  PAC_REQUEST_ANSWERED: {
    of: 'delegate',
    sql: (p) => [
      `UPDATE pac_campaign_request SET state = 'ANSWERED', opener_org_id = '${p.delegateOrg}',
         opened_by = '${p.delegate}', by_delegation = true, grant_id = '${p.grant}'
        WHERE org_id = $1::uuid`,
    ],
    payload: (id, p) => ({ requestId: id('pac_campaign_request'), userId: p.delegate }),
    to: ['delegate'],
  },
  PAC_CASE_REOPENED: {
    of: 'delegate',
    sql: (p) => [
      `UPDATE pac_anomaly_case SET opener_org_id = '${p.delegateOrg}', opened_by = '${p.delegate}',
         by_delegation = true, grant_id = '${p.grant}' WHERE org_id = $1::uuid`,
    ],
    payload: (id, p) => ({ caseId: id('pac_anomaly_case'), userId: p.delegate }),
    to: ['delegate'],
  },
  PAC_CASE_CLOSED: {
    of: 'delegate',
    sql: () => [`UPDATE pac_anomaly_case SET state = 'CLOSED' WHERE org_id = $1::uuid`],
    payload: (id, p) => ({ caseId: id('pac_anomaly_case'), userId: p.delegate }),
    to: ['delegate'],
  },
};
/** Notices that name no object: what they say is of the company they are sent for. */
const NO_OBJECT = new Set([
  'USAGE_QUOTA_REACHED',
  'GRANT_CALL_PUBLISHED',
  'EXCISE_INVOICES_TO_REVIEW',
  'EXCISE_KM_REQUEST',
  'PRACTICE_EXPORT_GENERATED',
  'COMPLIANCE_DEADLINE_REMINDER',
  // A fixed sentence, that names nothing.
  'ASSISTANCE_UPDATED',
  'PAC_CHECKLIST_CHANGED',
]);
/** Every notice starts from objects still open: another one may have closed them. */
const OPEN = [
  "UPDATE document_request SET status = 'OPEN' WHERE tenant_id = $1::uuid",
  "UPDATE pac_campaign_request SET state = 'OPEN' WHERE org_id = $1::uuid",
  "UPDATE pac_anomaly_case SET state = 'OPEN' WHERE org_id = $1::uuid",
];
/** Work of the server that sends nothing to people, and the invitation with its own tests. */
const NO_CHAT = new Set([
  'AttachmentOcrHandler',
  'DocumentOcrHandler',
  'PerceptionJobHandler',
  'MemberImportInvitationHandler',
]);

type HandlerClass = new (
  prisma: PrismaLike,
  channels: OutboxChannels,
  url?: unknown,
  other?: boolean,
) => OutboxEventHandler;

/** Every class that sends notices, found where it is written. */
async function handlerClasses(): Promise<Array<[string, HandlerClass]>> {
  const root = path.join(import.meta.dirname, '..', 'src');
  const found: Array<[string, HandlerClass]> = [];
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    const full = path.join(root, file);
    if (!readFileSync(full, 'utf8').includes('implements OutboxEventHandler')) continue;
    const exported = (await import(pathToFileURL(full).href)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(exported)) {
      if (typeof value === 'function' && /Handler$/.test(name) && !NO_CHAT.has(name))
        found.push([name, value as HandlerClass]);
    }
  }
  return found;
}

describe.runIf(Boolean(DATABASE_URL))('who receives the notices (A2-4)', () => {
  let made: Awaited<ReturnType<typeof twoOrganizations>>;
  let handlers: OutboxEventHandler[];
  const people = new Map<Side, People>();
  /** Chat id → who. */
  const chats = new Map<string, string>();
  const sent: Array<{ who: string; text: string }> = [];

  beforeAll(async () => {
    made = await twoOrganizations(DATABASE_URL!);
    const { prisma, pairs } = made;
    const users = new UserRepository(prisma);
    for (const { kind, owner, stranger } of pairs) {
      const link = async (who: string, userId: string) => {
        await prisma.channelIdentity.deleteMany({ where: { userId } });
        const externalId = `a2-${userId}`;
        await prisma.channelIdentity.create({
          data: { userId, channel: 'TELEGRAM', externalId, verifiedAt: new Date() },
        });
        chats.set(externalId, who);
        return userId;
      };
      const person = async (who: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
        link(
          who,
          (await users.createUser(owner.orgId, { email: `${who}-${owner.mark}@a2.local`, role }))
            .id,
        );
      const p: People = {
        admin: await link('admin', owner.adminId),
        operator: await person('operator', 'OPERATOR'),
        colleague: await person('colleague', 'MEMBER'),
        delegate: await link(
          'delegate',
          String(owner.rows.get('access_grant_beneficiary')?.user_id),
        ),
        delegateOrg: String(owner.rows.get('access_grant')?.grantee_org_id),
        grant: String(owner.rows.get('access_grant')?.id),
      };
      people.set(owner, p);
      // Who must receive nothing: another collaborator, an administrator with a narrower role, one
      // removed, one disabled, the administrator of another company who also works here.
      await person('another collaborator', 'MEMBER');
      const narrow = await person('narrow administrator', 'ADMIN');
      const role = await prisma.orgRole.create({
        data: {
          orgId: owner.orgId,
          name: `Ridotto ${kind}`,
          baseRole: 'ADMIN',
          permissions: ['practice.read:tenant'],
        },
      });
      await prisma.membership.updateMany({
        where: { userId: narrow },
        data: { customRoleId: role.id },
      });
      const removed = await person('removed administrator', 'ADMIN');
      await prisma.membership.updateMany({
        where: { userId: removed },
        data: { status: 'REVOKED' },
      });
      const off = await person('disabled administrator', 'ADMIN');
      await prisma.user.update({ where: { id: off }, data: { status: 'DISABLED' } });
      await link('administrator of another company', stranger.adminId);
      await prisma.membership.create({
        data: { userId: stranger.adminId, orgId: owner.orgId, role: 'MEMBER' },
      });
      // The people of the setup's objects: its administrator is everywhere, so the ones a notice
      // names are somebody else.
      for (const sql of [
        `UPDATE practice SET holder_user_id = '${p.colleague}' WHERE tenant_id = $1::uuid`,
        `UPDATE food_control_point SET assignee_id = '${p.colleague}' WHERE org_id = $1::uuid`,
      ])
        await prisma.$executeRawUnsafe(sql, owner.orgId);
    }
    const note = (chatId: string, text: string) => {
      sent.push({ who: chats.get(chatId) ?? `unknown ${chatId}`, text });
      return Promise.resolve();
    };
    const telegram: ChatNotifier = {
      sendMessage: note,
      sendDocument: (chatId, _file, caption) => note(chatId, caption),
    };
    handlers = (await handlerClasses()).flatMap(([name, Handler]) =>
      name === 'PacCaseClosedHandler'
        ? [false, true].map((again) => new Handler(prisma, { telegram }, undefined, again))
        : [new Handler(prisma, { telegram })],
    );
  }, 120_000);

  afterAll(async () => {
    await made?.close();
  });

  const pairOf = (n: Notice) => made.pairs.find((x) => x.kind === (n.kind ?? 'agri'))!;
  const idIn = (side: Side) => (table: string) => {
    const id = table === 'tenant' ? side.orgId : side.rows.get(table)?.id;
    if (typeof id !== 'string') throw new Error(`A2-4: no ${table}`);
    return id;
  };
  /** Who gets a notice, resolved and sent as the server does; a held one reaches nobody. */
  const receivers = async (eventType: string, n: Notice, elsewhere?: Side) => {
    const { owner } = pairOf(n);
    const p = { ...people.get(owner)! };
    // Elsewhere the people named are of that company, so only the object can stop the notice.
    if (elsewhere)
      for (const who of ['admin', 'operator', 'colleague', 'delegate']) p[who] = elsewhere.adminId;
    const handler = handlers.find((h) => h.eventType === eventType)!;
    sent.length = 0;
    const deliveries = await handler.resolveDeliveries({
      id: '00000000-0000-4000-8000-000000000001',
      tenantId: elsewhere?.orgId ?? (n.of ? p.delegateOrg : owner.orgId),
      eventType,
      payload: n.payload(idIn(owner), p),
      attempts: 1,
      createdAt: new Date(),
    } as unknown as ClaimedOutboxMessage);
    for (const d of deliveries) await d.send().catch(() => undefined);
    return { who: sent.map((s) => s.who).sort(), texts: sent.map((s) => s.text).join('\n') };
  };
  const prepare = async (n: Notice) => {
    const { owner } = pairOf(n);
    for (const sql of [...OPEN, ...(n.sql?.(people.get(owner)!) ?? [])])
      await made.prisma.$executeRawUnsafe(sql, owner.orgId);
  };

  it('knows every kind of notice there is', () => {
    expect(handlers.map((h) => h.eventType).sort()).toEqual(Object.keys(NOTICES).sort());
  });

  it('reaches exactly who each notice is for, and nobody of another company', async () => {
    const got: Record<string, string[]> = {};
    const leaked: string[] = [];
    for (const [type, n] of Object.entries(NOTICES)) {
      await prepare(n);
      got[type] = (await receivers(type, n)).who;
      // The same notice of another company, about an object that is not its own.
      const { owner, stranger } = pairOf(n);
      const other = await receivers(type, n, stranger);
      if (other.texts.includes(owner.mark) || (other.who.length > 0 && !NO_OBJECT.has(type)))
        leaked.push(`${type}: ${other.texts.slice(0, 200)}`);
    }
    expect(got).toEqual(
      Object.fromEntries(Object.entries(NOTICES).map(([type, n]) => [type, [...n.to].sort()])),
    );
    expect(leaked).toEqual([]);
  });

  it('sends the reminders of a followed deadline to the delegates of that part only', async () => {
    const reminder = (category: string, kind: Pair['kind']): Notice => ({
      ...NOTICES.COMPLIANCE_DEADLINE_REMINDER,
      kind,
      payload: () => ({
        deadlineId: 'x',
        category,
        title: 'Scadenza',
        dueDate: DUE,
        daysLeft: -1,
        thresholdDays: -1,
        userId: null,
      }),
    });
    const to = async (category: string, kind: Pair['kind'] = 'agri') =>
      (await receivers('COMPLIANCE_DEADLINE_REMINDER', reminder(category, kind))).who;
    const grants = (data: object) =>
      made.prisma.accessGrant.updateMany({
        where: { grantorOrgId: { in: made.pairs.map((p) => p.owner.orgId) } },
        data,
      });
    await grants({ remindOverdue: false });
    expect(await to('PAC')).toEqual(['admin']);
    await grants({ remindOverdue: true });
    expect(await to('PAC')).toEqual(['admin', 'delegate']);
    expect(await to('DURC')).toEqual(['admin']);
    expect(await to('ACCISE', 'artisan')).toEqual(['admin', 'delegate']);
    const { scope } = await made.prisma.accessGrant.findFirstOrThrow({
      where: { grantorOrgId: made.pairs[0].owner.orgId },
    });
    await grants({ scope: { types: ['practices', 'documents'] } });
    expect(await to('PAC')).toEqual(['admin']);
    expect(await to('ACCISE', 'artisan')).toEqual(['admin']);
    await grants({ scope: scope as object });
  });

  it('stops at once with the delegation, the person, the link or the company', async () => {
    const { prisma, pairs } = made;
    const owners = pairs.map((p) => p.owner);
    const all = async () => {
      const got = new Set<string>();
      for (const [type, n] of Object.entries(NOTICES)) {
        await prepare(n);
        for (const who of (await receivers(type, n)).who) got.add(who);
      }
      return [...got].sort();
    };
    const each = async (sql: string, of: (s: Side) => string) => {
      for (const s of owners) await prisma.$executeRawUnsafe(sql, of(s));
    };
    const org = (s: Side) => s.orgId;
    const colleague = (s: Side) => people.get(s)!.colleague;
    expect(await all()).toEqual(['admin', 'colleague', 'delegate', 'operator']);
    const cases: Array<[string, string, (s: Side) => string, string[]]> = [
      [
        "UPDATE access_grant SET status = 'REVOKED' WHERE grantor_org_id = $1::uuid",
        "UPDATE access_grant SET status = 'ACTIVE' WHERE grantor_org_id = $1::uuid",
        org,
        ['admin', 'colleague', 'operator'],
      ],
      [
        "UPDATE membership SET status = 'REVOKED' WHERE user_id = $1::uuid",
        "UPDATE membership SET status = 'ACTIVE' WHERE user_id = $1::uuid",
        colleague,
        ['admin', 'delegate', 'operator'],
      ],
      [
        'UPDATE channel_identity SET revoked_at = now() WHERE user_id = $1::uuid',
        'UPDATE channel_identity SET revoked_at = NULL WHERE user_id = $1::uuid',
        colleague,
        ['admin', 'delegate', 'operator'],
      ],
      [
        "UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1::uuid",
        "UPDATE tenant SET status = 'ACTIVE' WHERE id = $1::uuid",
        org,
        [],
      ],
    ];
    for (const [off, on, of, left] of cases) {
      await each(off, of);
      const got = await all();
      await each(on, of);
      expect({ off, got }).toEqual({ off, got: left });
    }
  });
});
