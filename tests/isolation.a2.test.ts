/**
 * A2-1: nobody reaches the data of another organization. An organization has a real object of
 * every kind; the administrator of another one, with the same modules, tries every route that has
 * an id in its address, then reads every list, summary and export. The routes and the tables are
 * read from the server and the database: a new one without its object here fails.
 */
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { DocumentWorker } from '../src/ai/ocr/document-worker.js';
import { loadConfig } from '../src/config/config.js';
import { ComplianceService } from '../src/core/compliance/compliance.service.js';
import { CompanyDocumentService } from '../src/core/documents/company-document.service.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { EmailIntakeService } from '../src/core/email-intake/email-intake.service.js';
import { ChannelLinkService } from '../src/core/identity/channel-link.service.js';
import { ChatInviteService } from '../src/core/identity/chat-invite.service.js';
import { CHAT_INVITE_EMAIL, LoginService } from '../src/core/identity/login.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { UploadLinkService } from '../src/core/upload-links/upload-link.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { SECTOR_FEATURES, sectorFeatureApplies } from '../src/modules/sector-features.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './helpers/auth.js';
import { fillOrganization, OWNER, readTables } from './helpers/filled-organization.js';
import { listenToChecks, sendComplete } from './helpers/request-writer.js';
import { unzip } from './helpers/unzip.js';

import type { FilledOrganization } from './helpers/filled-organization.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Route = { method: Method; url: string; permission: string };
type Side = FilledOrganization & {
  headers: { authorization: string };
  friend: { authorization: string };
};
type Pair = { kind: string; owner: Side; stranger: Side };
type Kind = 'agri' | 'artisan' | 'network';

/** The table of the object each id in an address stands for, by the word before it. */
const OBJECTS: Record<string, string> = {
  'grants/:': 'access_grant',
  'grantee/:': 'tenant',
  'photos/:': 'perception_media',
  'invitations/:': 'invitation',
  'practices/:': 'practice',
  'attachments/:': 'practice_attachment',
  'records/:': 'sector_record',
  'document-requests/:': 'document_request',
  'comments/:': 'practice_comment',
  'members/:': 'user',
  'chat-invites/:': 'chat_invite',
  'channels/:': 'channel_identity',
  'beneficiaries/:': 'user',
  'roles/:': 'org_role',
  'assistance/:': 'assistance_request',
  'network/members/:': 'organization_relation',
  'imported/:': 'member_import_company',
  'member-modules/:': 'organization_relation',
  'memberships/:': 'organization_relation',
  'communications/:': 'communication',
  'parcels/:': 'land_parcel',
  'plots/:': 'field_plot',
  'links/:': 'plot_parcel_link',
  'tenures/:': 'land_tenure',
  'crop-plan-lines/:': 'crop_plan_line',
  'crop-plan-versions/:': 'crop_plan_version',
  'matches/:': 'sector_record',
  'campaigns/:': 'pac_campaign',
  'campaign-interventions/:': 'pac_campaign_intervention',
  'surfaces/:': 'pac_campaign_surface',
  'checklist-items/:': 'pac_checklist_item',
  'checklist-evidence/:': 'pac_checklist_evidence',
  'packages/:': 'pac_package',
  'checks/:': 'pac_check',
  'inspections/:': 'pac_inspection',
  'nonconformities/:': 'pac_nonconformity',
  'corrective-actions/:': 'pac_corrective_action',
  'record-documents/:': 'pac_record_document',
  'campaign-requests/:': 'pac_campaign_request',
  'anomaly-cases/:': 'pac_anomaly_case',
  'anomaly-evidence/:': 'pac_anomaly_evidence',
  'calls/:': 'grant_call',
  'managed-calls/:': 'grant_call',
  'managed-calls/versions/:': 'grant_call_version',
  'grant-applications/:': 'grant_application',
  'expenses/:': 'grant_expense',
  'sites/:': 'waste_site',
  'screenings/:': 'waste_screening',
  'types/:': 'waste_type',
  'partners/:': 'waste_partner',
  'register/:': 'waste_register_entry',
  'forms/:': 'waste_form',
  'deliveries/:': 'waste_delivery',
  'establishments/:': 'food_establishment',
  'plans/:': 'food_safety_plan',
  'points/:': 'food_control_point',
  'readings/:': 'food_reading',
  'non-conformities/:': 'food_non_conformity',
  'lots/:': 'food_lot',
  'lot-inputs/:': 'food_lot_input',
  'lot-outputs/:': 'food_lot_output',
  'recalls/:': 'food_recall',
  'recall-lots/:': 'food_recall_lot',
  'recall-notices/:': 'food_recall_notice',
  'recall-authorities/:': 'food_recall_authority',
  'vehicles/:': 'excise_vehicle',
  'possession/:': 'excise_vehicle_possession',
  'km/:': 'excise_km_reading',
  'invoices/:': 'excise_invoice',
  'lines/:': 'excise_invoice_line',
  'declarations/:': 'excise_declaration',
  'wineries/:': 'winery',
  'vessels/:': 'wine_vessel',
  'products/:': 'plant_product',
  'winery/products/:': 'wine_product',
  'opening-stocks/:': 'wine_opening_stock',
  'operations/:': 'wine_operation',
  'equipment/:': 'field_equipment',
  'operators/:': 'field_operator',
  'documents/:': 'company_document',
  'email-intake/:': 'email_intake',
  'upload-links/:': 'upload_link',
  'deadlines/:': 'compliance_deadline',
  'jobs/:': 'perception_job',
  'drafts/:': 'perception_draft',
  'media/:': 'perception_media',
};
const REGISTER_FILES = /\/records\/:id\/attachments\/:/;
/** Not an object: a register, a year, the number of a version. */
const PLAIN: Record<string, string> = { feature: 'field_book', campaign: '2026', version: '1' };

function tableOf(url: string, before: string): string | undefined {
  const words = before.split('/').filter((w) => w && !w.startsWith(':'));
  const last = words.at(-1) ?? '';
  if (last === 'attachments' && REGISTER_FILES.test(url)) return 'sector_record_attachment';
  if (last === 'comments' && url.startsWith('/grants/')) return 'delegate_comment';
  return OBJECTS[`${words.at(-2)}/${last}/:`] ?? OBJECTS[`${last}/:`];
}

/** The address with the ids of an organization, or the first id nobody described here. */
function addressOf(route: Route, side: FilledOrganization): { url: string; unknown?: string } {
  let unknown: string | undefined;
  const url = route.url.replace(/:([a-zA-Z]+)/g, (_all, name: string, at: number) => {
    if (PLAIN[name]) return PLAIN[name];
    const table = tableOf(route.url, route.url.slice(0, at));
    const row = table ? side.rows.get(table) : undefined;
    const id =
      name === 'orgId'
        ? (side.rows.get('organization_relation')?.child_org_id ?? row?.id)
        : row?.id;
    if (typeof id === 'string') return id;
    unknown ??= `${route.method} ${route.url}: ${name}`;
    return randomUUID();
  });
  return { url, ...(unknown ? { unknown } : {}) };
}

const WHY = { reason: 'Prova' };
const NOTE = { note: 'Prova' };
const EXTRA: Record<string, Record<string, unknown>> = {
  'GET /upload-links': { practiceId: '@' },
  'GET /excise/declarations/:id/export': { format: 'pdf' },
  'POST /practices/:id/attachments/:attachmentId/validation': { documentType: 'receipt' },
  'POST /network/member-modules/:orgId/features': { feature: 'training_safety' },
  'POST /pac/campaigns/:id/packages': { grantId: '@' },
  'POST /pac/checks/:id/cancel': WHY,
  'POST /pac/campaigns/:id/inspections': {
    inspectedOn: '2026-06-02',
    body: 'Prova',
    kind: 'OTHER',
  },
  'POST /pac/campaigns/:id/nonconformities': { description: 'Prova' },
  'POST /pac/nonconformities/:id/resolve': NOTE,
  'POST /pac/nonconformities/:id/close': WHY,
  'POST /pac/nonconformities/:id/reopen': WHY,
  'POST /pac/nonconformities/:id/actions': { description: 'Prova', dueDate: '2099-01-01' },
  'POST /pac/campaign-requests/:id/answers': NOTE,
  'POST /waste/types/:id/confirm': { eerCode: '150101' },
  'POST /food-safety/recalls/:id/notices': {
    kind: 'CUSTOMER',
    customerName: 'Prova',
    channel: 'PHONE',
  },
  'POST /excise/vehicles/:id/eligibility': WHY,
};
// The delegate's twin of a route asks for the same things.
const extraOf = (r: Route) =>
  EXTRA[
    `${r.method} ${r.url.replace(/^\/grants\/:(grantId|id)(?=\/(pac|waste|food-safety|excise|practices)\/)/, '')}`
  ];
/** The object a field of a request names, among the ones of who sends it. */
const FIELDS: Record<string, string> = {
  grantId: 'access_grant',
  documentId: 'company_document',
  documentIds: 'company_document',
  plotId: 'field_plot',
  parcelId: 'land_parcel',
  attachmentId: 'practice_attachment',
  assigneeId: 'user',
  userId: 'access_grant_beneficiary',
  userIds: 'user',
  holderUserId: 'user',
  roleId: 'org_role',
  siteId: 'waste_site',
  typeId: 'waste_type',
  partnerId: 'waste_partner',
  plantId: 'waste_partner',
  establishmentId: 'food_establishment',
  lotId: 'food_lot',
  lotIds: 'food_lot',
  pointId: 'food_control_point',
  vehicleId: 'excise_vehicle',
  vesselId: 'wine_vessel',
  productId: 'wine_product',
  interventionId: 'pac_intervention',
  practiceId: 'practice',
  callId: 'grant_call',
  recordId: 'sector_record',
  itemId: 'pac_checklist_item',
};
const idOf = (side: FilledOrganization) => (field: string) => {
  const row = side.rows.get(FIELDS[field] ?? '');
  const id = field === 'userId' ? row?.user_id : row?.id;
  return typeof id === 'string' ? id : undefined;
};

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
const ENDS =
  /(archive|close|void|revoke|withdraw|leave|cancel|discard|remove|reject|retire|end|refuse)$/;
/** Reading first, then changing, then what ends an object, then what ends the way to reach it. */
function turnOf(r: Route): number {
  if (/^\/grants\/:id\/(revoke|beneficiaries\/remove)$|^\/members\/.*channels/.test(r.url))
    return 6;
  if (r.method === 'DELETE') return 5;
  if (r.method === 'POST') return ENDS.test(r.url) ? 4 : 3;
  return { GET: 0, PUT: 1, PATCH: 2 }[r.method];
}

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
  const run = randomUUID().slice(0, 8);
  const routes: Route[] = [];
  const pairs: Pair[] = [];
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let tables: Awaited<ReturnType<typeof readTables>>;

  beforeAll(async () => {
    listenToChecks();
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const storage = new LocalStorageService(path.join(os.tmpdir(), `sinfonia-a2-${run}`));
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    tables = await readTables(prisma);
    const side = async (kind: Kind, name: string): Promise<Side> => {
      const network = kind === 'network';
      const module = network ? 'generic' : kind;
      const mark = `riservato-${kind}-${name}-${run}`;
      const { id: orgId } = await tenants.createTenant({ name: `${mark} ditta`, module });
      const friend = await tenants.createTenant({
        name: `Collegata ${kind} ${name} ${run}`,
        module,
      });
      const friendAdmin = await users.createUser(friend.id, {
        email: `collegata-${kind}-${name}-${run}@a2.local`,
        role: 'ADMIN',
      });
      const admin = await users.createUser(orgId, { email: `${mark}@a2.local`, role: 'ADMIN' });
      const enabled = SECTOR_FEATURES.map((f): string => f.id).filter((id) =>
        sectorFeatureApplies(id, module),
      );
      await prisma.tenant.update({
        where: { id: orgId },
        data: network
          ? { type: 'NETWORK' }
          : { enabledFeatures: enabled, miniAppFeatures: enabled },
      });
      const filled = await fillOrganization(prisma, tables, {
        orgId,
        adminId: admin.id,
        friendId: friend.id,
        friendAdminId: friendAdmin.id,
        network,
        mark,
        storage,
      });
      // The invitations by Telegram are in the same table, told apart by the address.
      const chat = await prisma.invitation.create({
        data: {
          orgId,
          email: CHAT_INVITE_EMAIL,
          role: 'MEMBER',
          tokenHash: `${mark}-chat`,
          expiresAt: new Date('2099-01-01'),
        },
      });
      filled.rows.set('chat_invite', { id: chat.id });
      filled.ids.add(chat.id);
      // A delegate withdraws only what they wrote themselves.
      const comment = await prisma.practiceComment.create({
        data: {
          tenantId: orgId,
          practiceId: String(filled.rows.get('practice')?.id),
          authorId: friendAdmin.id,
          actorOrgId: friend.id,
          body: `${mark} commento del delegato`,
        },
      });
      filled.rows.set('delegate_comment', { id: comment.id });
      filled.ids.add(comment.id);
      return {
        ...filled,
        headers: authHeaders(orgId, admin.id),
        friend: authHeaders(friend.id, friendAdmin.id),
      };
    };
    for (const kind of ['agri', 'artisan', 'network'] as const) {
      pairs.push({
        kind,
        owner: await side(kind, 'nostra'),
        stranger: await side(kind, 'altra'),
      });
    }

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3043',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-a2',
      RATE_LIMIT_PER_MINUTE: '1000000',
      RATE_LIMIT_AI_PER_MINUTE: '1000000',
      RATE_LIMIT_TENANT_PER_MINUTE: '1000000',
      PERCEPTION_API: 'true',
      ...TEST_AUTH_ENV,
    });
    const practiceService = new PracticeApplicationService(prisma, { storageService: storage });
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    const sender = new SimulatedEmailSender();
    const documents = new CompanyDocumentService(prisma, { storage });
    const principals = testPrincipals(prisma);
    app = buildServer(cfg, createLogger(cfg), {
      principals,
      emailIntake: new EmailIntakeService(prisma, {
        documents,
        principals,
        storage,
        settings: { address: 'documenti@a2.local', authservId: 'a2.local', authSource: 'arc' },
      }),
      uploadLinks: new UploadLinkService(prisma, { documents, principals }),
      prisma,
      storage,
      login: new LoginService(prisma, sender, TEST_AUTH_SECRET),
      channelLinks: new ChannelLinkService(prisma, sender, TEST_AUTH_SECRET),
      chatInvites: new ChatInviteService(prisma),
      memberImport: { emailsPerMinute: 1 },
      practiceService,
      complianceService: new ComplianceService(prisma),
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService }),
      contextService: new ContextService(practiceService),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) {
        if (method === 'HEAD' || method === 'OPTIONS') continue;
        const permission = route.config?.permission ?? 'public';
        // The console is another door, with its own tests.
        if (permission === 'platform' || permission === 'public') continue;
        routes.push({ method: method as Method, url: route.url, permission });
      }
    });
    await app.ready();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  /** Sends a route on behalf of somebody, with the ids of the organization it aims at. */
  const send = async (r: Route, aim: Side, by: Side, headers = by.headers, start = extraOf(r)) => {
    const { url } = addressOf(r, aim);
    const asks = r.method === 'GET' || r.method === 'DELETE';
    const { answer, request } = await sendComplete(
      (q) => {
        const query = asks ? new URLSearchParams(q as Record<string, string>).toString() : '';
        return app.inject({
          method: r.method,
          url: query ? `${url}?${query}` : url,
          headers,
          ...(asks ? {} : { payload: q }),
        });
      },
      idOf(by),
      start,
    );
    let code = '';
    if (answer.statusCode >= 400) {
      code = answer.json<{ error?: { code?: string } }>().error?.code ?? '';
    }
    return { status: answer.statusCode, code, answer, request };
  };
  const nameOf = (r: Route) => `${r.method} ${r.url}`;
  const withObject = () => routes.filter((r) => /:(?!feature|campaign|version\b)/.test(r.url));
  const refused = (a: { status: number }) => a.status === 404 || a.status === 403;
  const say = (a: Awaited<ReturnType<typeof send>>) =>
    `${a.status} ${a.answer.body.slice(0, 200)} to ${JSON.stringify(a.request).slice(0, 200)}`;

  /** What every table holds of an organization, in one line per table. */
  const contents = async (side: Side) => {
    const out: Record<string, string> = {};
    for (const [table, columns] of tables) {
      const names = columns.map((c) => c.name);
      const owner = OWNER.find((n) => names.includes(n));
      const where = [
        ...(owner ? [`t."${owner}" = $1::uuid`] : []),
        ...(names.includes('id') ? ['t.id::text = ANY ($2::text[])'] : []),
      ];
      if (where.length === 0) continue;
      const [found] = await prisma.$queryRawUnsafe<Array<{ sum: string | null }>>(
        `SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS sum FROM "${table}" t
          WHERE $1::uuid IS NOT NULL AND $2::text[] IS NOT NULL AND (${where.join(' OR ')})`,
        side.orgId,
        [...side.ids],
      );
      out[table] = found?.sum ?? '-';
    }
    return out;
  };

  it('knows the object behind every id in an address', () => {
    expect(withObject().length).toBeGreaterThan(500);
    const unknown = withObject().flatMap((r) => addressOf(r, pairs[0].owner).unknown ?? []);
    // A new kind of object goes in OBJECTS, so the tests below try it.
    expect(unknown).toEqual([]);
  });

  it('refuses every operation on an object of another organization', async () => {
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
