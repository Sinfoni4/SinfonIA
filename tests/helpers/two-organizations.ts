/**
 * A2: pairs of organizations with the same modules and a real object of every kind, on a server
 * that listens. Shared by the tests that try to reach from one what belongs to the other.
 */
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { ContextService } from '../../src/ai/context/context.service.js';
import { DecisionEngine } from '../../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../../src/ai/execution/executor.service.js';
import { InterpreterService } from '../../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../../src/config/config.js';
import { isPlatformPermission } from '../../src/core/authz/platform.js';
import { ComplianceService } from '../../src/core/compliance/compliance.service.js';
import { CompanyDocumentService } from '../../src/core/documents/company-document.service.js';
import { SimulatedEmailSender } from '../../src/core/email/email.sender.js';
import { EmailIntakeService } from '../../src/core/email-intake/email-intake.service.js';
import { ChannelLinkService } from '../../src/core/identity/channel-link.service.js';
import { ChatInviteService } from '../../src/core/identity/chat-invite.service.js';
import { CHAT_INVITE_EMAIL, LoginService } from '../../src/core/identity/login.service.js';
import { PracticeApplicationService } from '../../src/core/practice/practice.application.service.js';
import { UploadLinkService } from '../../src/core/upload-links/upload-link.service.js';
import { createPrismaClient } from '../../src/data/db/prisma.js';
import { TenantRepository } from '../../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../../src/data/storage/storage.service.js';
import { buildServer } from '../../src/interface/http/server.js';
import { SECTOR_FEATURES, sectorFeatureApplies } from '../../src/modules/sector-features.js';
import { createLogger } from '../../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './auth.js';
import { fillOrganization, OWNER, readTables } from './filled-organization.js';
import { listenToChecks, sendComplete, watchFields } from './request-writer.js';

import type { FilledOrganization } from './filled-organization.js';
import type { FastifyInstance } from 'fastify';

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
export type Route = { method: Method; url: string; permission: string };
export type Side = FilledOrganization & {
  headers: { authorization: string };
  friend: { authorization: string };
};
export type Pair = { kind: 'agri' | 'artisan' | 'network'; owner: Side; stranger: Side };

/** The table of the object each id in an address stands for, by the word before it. */
export const OBJECTS: Record<string, string> = {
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
  'sinfonia-access/:': 'platform_access',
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
export const PLAIN: Record<string, string> = {
  feature: 'field_book',
  campaign: '2026',
  version: '1',
};

function tableOf(url: string, before: string): string | undefined {
  const words = before.split('/').filter((w) => w && !w.startsWith(':'));
  const last = words.at(-1) ?? '';
  if (last === 'attachments' && REGISTER_FILES.test(url)) return 'sector_record_attachment';
  if (last === 'comments' && url.startsWith('/grants/')) return 'delegate_comment';
  return OBJECTS[`${words.at(-2)}/${last}/:`] ?? OBJECTS[`${last}/:`];
}

/** The address with the ids of an organization, or the first id nobody described here. */
export function addressOf(
  route: Route,
  side: FilledOrganization,
  instead: Record<string, string> = {},
): { url: string; unknown?: string } {
  let unknown: string | undefined;
  const url = route.url.replace(/:([a-zA-Z]+)/g, (_all, name: string, at: number) => {
    if (instead[name]) return instead[name];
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
  'POST /practices/:id/attachments/:attachmentId/validation': {
    documentType: 'receipt',
    fields: { documentDate: '2026-06-01', totalAmount: 10 },
  },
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
  // A3-4: what the setup asks for.
  'POST /sinfonia-access/:id/accept': { parts: ['practices'], hours: 1 },
};
// The delegate's twin of a route asks for the same things.
export const extraOf = (r: Route) => {
  const own = r.url
    .replace(/^\/grants\/:(grantId|id)(?=\/(pac|waste|food-safety|excise|practices)\/)/, '')
    .replace(/^\/practices\/:practiceId/, '/practices/:id');
  return EXTRA[`${r.method} ${own}`];
};
/** The name of a route without the delegation it goes through. */
export const withoutGrant = (r: Route) =>
  `${r.method} ${r.url.replace(/^\/grants\/:(grantId|id)(?=\/.)/, '')}`;
/** The object a field of a request names, among the ones of who sends it. */
export const FIELDS: Record<string, string> = {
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
export const idOf = (side: FilledOrganization) => (field: string) => {
  const row = side.rows.get(FIELDS[field] ?? '');
  const id = field === 'userId' ? row?.user_id : row?.id;
  return typeof id === 'string' ? id : undefined;
};

const ENDS =
  /(archive|close|void|revoke|withdraw|leave|cancel|discard|remove|reject|retire|end|refuse)$/;
/** Reading first, then changing, then what ends an object, then what ends the way to reach it. */
export function turnOf(r: Route): number {
  if (/^\/grants\/:id\/(revoke|beneficiaries\/remove)$|^\/members\/.*channels/.test(r.url))
    return 6;
  if (r.method === 'DELETE') return 5;
  if (r.method === 'POST') return ENDS.test(r.url) ? 4 : 3;
  return { GET: 0, PUT: 1, PATCH: 2 }[r.method];
}

export async function twoOrganizations(databaseUrl: string) {
  const run = randomUUID().slice(0, 8);
  const routes: Route[] = [];
  const pairs: Pair[] = [];
  listenToChecks();
  const prisma = createPrismaClient(databaseUrl);
  await prisma.$connect();
  const storage = new LocalStorageService(path.join(os.tmpdir(), `sinfonia-a2-${run}`));
  const tenants = new TenantRepository(prisma);
  const users = new UserRepository(prisma);
  const tables = await readTables(prisma);
  const side = async (kind: Pair['kind'], name: string): Promise<Side> => {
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
      data: network ? { type: 'NETWORK' } : { enabledFeatures: enabled, miniAppFeatures: enabled },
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
    DATABASE_URL: databaseUrl,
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
  const app = buildServer(cfg, createLogger(cfg), {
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
  watchFields(app as unknown as FastifyInstance);
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) {
      if (method === 'HEAD' || method === 'OPTIONS') continue;
      const permission = route.config?.permission ?? 'public';
      // The console is another door, with its own tests.
      if (isPlatformPermission(permission) || permission === 'public') continue;
      routes.push({ method: method as Method, url: route.url, permission });
    }
  });
  await app.ready();

  /** Sends a route on behalf of somebody, with the ids of the organization it aims at. */
  const send = async (
    r: Route,
    aim: Side,
    by: Side,
    headers = by.headers,
    start = extraOf(r),
    instead: Record<string, string> = {},
  ) => {
    const { url } = addressOf(r, aim, instead);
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

  /** What every table holds of an organization, or only the objects of the setup, table by table. */
  const contents = async (side: Side, whole = true) => {
    const out: Record<string, string> = {};
    for (const [table, columns] of tables) {
      const names = columns.map((c) => c.name);
      const owner = OWNER.find((n) => names.includes(n));
      const where = [
        ...(owner && whole ? [`t."${owner}" = $1::uuid`] : []),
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

  const close = async () => {
    await app.close();
    await prisma.$disconnect();
  };
  return {
    prisma,
    app,
    routes,
    pairs,
    tables,
    send,
    nameOf,
    withObject,
    refused,
    say,
    contents,
    close,
  };
}
