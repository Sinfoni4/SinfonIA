/**
 * M10e-1 (docs/mobile/PIANO_M10E.md): «Dati raccolti» of one organization. Only who reads a module
 * for the whole organization sees it, with the numbers of the module itself; what has arrived is
 * listed with who wrote it, across the modules, a page at a time; nothing of another organization.
 */
import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import {
  ARRIVALS_LIMIT,
  listArrivals,
  type ArrivalsPage,
} from '../src/core/dashboard/collected-arrivals.service.js';
import {
  collectedPending,
  type CollectedAccess,
  type CollectedPending,
} from '../src/core/dashboard/collected.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;

type Body<T> = { success: boolean; data: T; error?: { code: string } };

describe.runIf(Boolean(DATABASE_URL))('«Dati raccolti» (M10e-1) with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', haulier: '', other: '' };
  const people = { admin: '', operator: '', member: '', narrow: '', outside: '', haulier: '' };
  const email = (name: string) => `${name}-${run}@m10e1.local`;

  const get = async <T>(url: string, who: Record<string, string>) => {
    const res = await app.inject({ method: 'GET', url, headers: who });
    return { status: res.statusCode, body: res.json<Body<T>>() };
  };
  const admin = () => authHeaders(org.farm, people.admin, 'ADMIN');
  const pending = async (who: Record<string, string> = admin()) => {
    const r = await get<CollectedPending>('/dashboard/pending', who);
    expect(r.status).toBe(200);
    return r.body.data;
  };
  const arrivals = async (query = '', who: Record<string, string> = admin()) => {
    const r = await get<ArrivalsPage>(`/dashboard/arrivals${query}`, who);
    expect(r.status).toBe(200);
    return r.body.data;
  };
  const counts = (p: CollectedPending) =>
    Object.fromEntries(p.modules.flatMap((m) => m.items.map((i) => [i.key, i.count])));
  const access = (over: Partial<CollectedAccess>): CollectedAccess => ({
    orgId: org.farm,
    userId: people.admin,
    modules: [],
    phoneOnly: [],
    confidential: true,
    attachments: true,
    ...over,
  });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: 'agri' | 'artisan') =>
      (await tenants.createTenant({ name: `${name} ${run}`, module })).id;
    org.farm = await tenant('Azienda M10e', 'agri');
    org.haulier = await tenant('Trasporti M10e', 'artisan');
    org.other = await tenant('Altra M10e', 'agri');
    await prisma.tenant.update({
      where: { id: org.farm },
      data: {
        enabledFeatures: ['field_book', 'food_safety', 'waste_records', 'winery', 'pac_campaign'],
        miniAppFeatures: ['farm_fuel', 'field_book'],
        availableFeatures: [
          'field_book',
          'food_safety',
          'waste_records',
          'winery',
          'pac_campaign',
          'farm_fuel',
        ],
      },
    });
    await prisma.tenant.update({
      where: { id: org.haulier },
      data: { enabledFeatures: ['excise_refund'], availableFeatures: ['excise_refund'] },
    });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: email(name), role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.narrow = await user(org.farm, 'narrow', 'OPERATOR');
    people.outside = await user(org.other, 'outside', 'ADMIN');
    people.haulier = await user(org.haulier, 'haulier', 'ADMIN');
    const role = await prisma.orgRole.create({
      data: {
        orgId: org.farm,
        name: 'Solo rifiuti',
        baseRole: 'OPERATOR',
        permissions: ['waste_records.read:tenant'],
      },
    });
    await prisma.membership.update({
      where: { userId_orgId: { userId: people.narrow, orgId: org.farm } },
      data: { customRoleId: role.id },
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3041',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-m10e1',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const service = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      practiceService: service,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: service }),
      contextService: new ContextService(service),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it('starts empty, and says which registers are on only for the phone', async () => {
    expect(await pending()).toEqual({
      total: 0,
      modules: [],
      phoneOnly: [expect.stringMatching(/carburante/i)],
    });
    const page = await arrivals();
    expect(page.items).toEqual([]);
    expect(page.next).toBeNull();
    expect(page.modules.map((m) => m.id)).toContain('documents');
    // PAC campaigns are counted among what is missing, not among what arrives (choice 1a).
    expect(page.modules.map((m) => m.id)).not.toContain('pac_campaign');
  });

  it('is refused to a collaborator and to who is not signed in', async () => {
    const member = authHeaders(org.farm, people.member, 'MEMBER');
    for (const url of ['/dashboard/pending', '/dashboard/arrivals']) {
      expect((await get(url, member)).status).toBe(403);
      expect((await get(url, {})).status).toBe(401);
      // The role comes from the database: a token that claims more gives nothing.
      expect((await get(url, authHeaders(org.farm, people.member, 'ADMIN'))).status).toBe(403);
      expect((await get(url, authHeaders(org.farm, people.outside, 'ADMIN'))).status).not.toBe(200);
    }
  });

  it('follows an entry of the field book from the phone to its approval', async () => {
    const written = await app.inject({
      method: 'POST',
      url: '/mobile/sector/field_book/records',
      headers: authHeaders(org.farm, people.member, 'MEMBER'),
      payload: {
        kind: 'treatment',
        data: { date: '2026-12-01', product: 'Prodotto di prova', crop: 'Vite', plot: 'Campo 1' },
        draft: true,
      },
    });
    expect(written.statusCode).toBe(201);
    const id = written.json<Body<{ id: string }>>().data.id;
    expect(counts(await pending())).toEqual({ DRAFT: 1 });
    const [line] = (await arrivals()).items;
    expect(line).toMatchObject({
      id,
      module: 'field_book',
      by: email('member'),
      day: '2026-12-01',
      channel: 'mobile',
      state: { label: 'Bozza', tone: 'todo' },
      voided: false,
    });
    expect(line.title).toContain('Prodotto di prova');

    await prisma.sectorRecord.update({ where: { id }, data: { reviewState: 'INCOMPLETE' } });
    const incomplete = (await pending()).modules[0].items[0];
    expect(incomplete).toMatchObject({ key: 'INCOMPLETE', count: 1 });
    expect(incomplete.detail).toContain('Prodotto non scelto dal catalogo (1)');

    await prisma.sectorRecord.update({ where: { id }, data: { reviewState: 'CORRECTED' } });
    expect(counts(await pending())).toEqual({ CORRECTED: 1 });

    await prisma.sectorRecord.update({ where: { id }, data: { reviewState: 'APPROVED' } });
    expect((await pending()).total).toBe(0);
    expect((await arrivals()).items[0].state).toEqual({ label: 'Approvata', tone: 'ok' });

    // Voided: still in the list, recognizable, and nothing to complete.
    await prisma.sectorRecord.update({
      where: { id },
      data: { reviewState: 'DRAFT', voidedAt: new Date(), voidReason: 'prova' },
    });
    expect((await pending()).total).toBe(0);
    expect((await arrivals()).items[0]).toMatchObject({
      voided: true,
      state: { label: 'Annullata' },
    });
  });

  it('counts HACCP, waste and CAP campaigns as their own pages do', async () => {
    const place = await prisma.foodEstablishment.create({
      data: { orgId: org.farm, name: 'Laboratorio di prova' },
    });
    const point = await prisma.foodControlPoint.create({
      data: {
        orgId: org.farm,
        establishmentId: place.id,
        name: 'Cella',
        kind: 'TEMPERATURE',
        frequency: 'DAILY',
      },
    });
    await prisma.foodReading.create({
      data: {
        orgId: org.farm,
        establishmentId: place.id,
        pointId: point.id,
        pointVersion: 1,
        measuredAt: new Date(Date.now() - 3 * DAY),
        value: 4.5,
        unit: '°C',
        conform: true,
        recordedBy: people.operator,
      },
    });
    await prisma.foodNonConformity.create({
      data: {
        orgId: org.farm,
        establishmentId: place.id,
        year: 2026,
        number: 1,
        description: 'Riservata: non deve uscire dalla pagina del modulo',
        openedBy: people.outside,
      },
    });
    const campaign = await prisma.pacCampaign.create({ data: { orgId: org.farm, year: 2026 } });
    await prisma.pacCampaignRequest.create({
      data: {
        orgId: org.farm,
        campaignId: campaign.id,
        message: 'Manca il titolo di conduzione',
        dueDate: new Date('2026-01-10'),
        openerOrgId: org.farm,
      },
    });
    const site = await prisma.wasteSite.create({ data: { orgId: org.farm, name: 'Magazzino' } });
    await prisma.complianceDeadline.create({
      data: {
        tenantId: org.farm,
        category: 'RIFIUTI',
        title: 'Deposito temporaneo da svuotare',
        dueDate: new Date(Date.now() + 5 * DAY),
        wasteSiteId: site.id,
      },
    });

    const data = await pending();
    expect(counts(data)).toEqual({
      HACCP_DUE: 1,
      HACCP_NC: 1,
      WASTE_STORAGE: 1,
      PAC_REQUESTS: 1,
    });
    expect(data.total).toBe(4);
    const requests = data.modules.flatMap((m) => m.items).find((i) => i.key === 'PAC_REQUESTS');
    expect(requests?.detail).toBe('1 scaduta');

    const overview = await get<{
      establishments: Array<{ points: Array<{ due: boolean }>; openNonConformities: number }>;
    }>('/food-safety', admin());
    expect(overview.status).toBe(200);
    const e = overview.body.data.establishments;
    expect(e.flatMap((x) => x.points).filter((p) => p.due)).toHaveLength(1);
    expect(e[0].openNonConformities).toBe(1);

    const food = (await arrivals('?module=food_safety')).items;
    expect(food).toHaveLength(2);
    expect(food.find((i) => i.title.startsWith('Controllo'))).toMatchObject({
      title: 'Controllo: Cella, 4,5 °C',
      by: email('operator'),
      state: { label: 'Conforme', tone: 'ok' },
      channel: null,
    });
    // Who acted from outside the organization is not named, and the description stays there.
    expect(food.find((i) => i.title === 'Non conformità 1/2026')?.by).toBe('Tramite delega');
    expect(JSON.stringify(food)).not.toContain('Riservata');
    expect(JSON.stringify(food)).not.toContain(email('outside'));
  });

  it('keeps the documents for administrators only from the others', async () => {
    const doc = (title: string, visibility: 'ORGANIZATION' | 'ADMINS', source: string) =>
      prisma.companyDocument.create({
        data: {
          orgId: org.farm,
          title,
          category: 'altro',
          source,
          visibility,
          uploadedBy: source === 'link' ? null : people.admin,
        },
      });
    await doc('Contratto di prova', 'ADMINS', 'dashboard');
    await doc('Bolletta di prova', 'ORGANIZATION', 'link');
    const titles = async (who: Record<string, string>) =>
      (await arrivals('?module=documents', who)).items.map((i) => i.title);
    expect((await titles(admin())).sort()).toEqual(['Bolletta di prova', 'Contratto di prova']);
    const operator = authHeaders(org.farm, people.operator, 'OPERATOR');
    expect(await titles(operator)).toEqual(['Bolletta di prova']);
    expect(counts(await pending()).ARCHIVE_REVIEW).toBe(2);
    expect(counts(await pending(operator)).ARCHIVE_REVIEW).toBe(1);
    const [link] = (await arrivals('?module=documents', operator)).items;
    expect(link).toMatchObject({ by: 'Persona esterna', channel: 'link' });
    expect(link.documentId).toBe(link.id);
  });

  it('shows a person with a narrow role only the module they read', async () => {
    const who = authHeaders(org.farm, people.narrow, 'OPERATOR');
    expect(Object.keys(counts(await pending(who)))).toEqual(['WASTE_STORAGE']);
    const page = await arrivals('', who);
    expect(page.modules.map((m) => m.id)).toEqual(['waste_records']);
    expect(page.items).toEqual([]);
    // Asking for another module by hand gives nothing.
    expect((await arrivals('?module=food_safety', who)).items).toEqual([]);
  });

  it('never shows anything of another organization', async () => {
    const who = authHeaders(org.other, people.outside, 'ADMIN');
    expect((await arrivals('?days=90', who)).items).toEqual([]);
    expect((await pending(who)).total).toBe(0);
    expect((await arrivals(`?person=${people.member}`, who)).items).toEqual([]);
  });

  it('counts the excise refund only while its quarter is open, and tells an invoice once', async () => {
    const file = await prisma.companyDocument.create({
      data: { orgId: org.haulier, title: 'Fattura.pdf', category: 'altro', source: 'dashboard' },
    });
    await prisma.exciseInvoice.create({
      data: {
        orgId: org.haulier,
        number: 'P1',
        format: 'PDF_TEXT',
        readBy: 'TEXT',
        pages: 1,
        fileName: 'prova.pdf',
        contentHash: createHash('sha256').update(run).digest('hex'),
        documentId: file.id,
        uploadedBy: people.haulier,
      },
    });
    await prisma.exciseVehicle.create({
      data: { orgId: org.haulier, plate: `P${run.slice(0, 6).toUpperCase()}`, kind: 'TRUCK' },
    });
    const own = access({
      orgId: org.haulier,
      userId: people.haulier,
      modules: [
        { id: 'excise_refund', label: 'Accise' },
        { id: 'documents', label: 'Archivio' },
      ],
    });
    const at = async (day: string) =>
      counts(await collectedPending(prisma, own, undefined, new Date(`${day}T10:00:00Z`)));
    expect(await at('2027-01-10')).toMatchObject({
      EXCISE_INVOICES: 1,
      EXCISE_VEHICLES: 1,
      EXCISE_KM: 1,
    });
    // After the window of the quarter nobody waits for the km any more.
    expect(await at('2027-02-10')).not.toHaveProperty('EXCISE_KM');

    const all = await listArrivals(prisma, own, { days: 30 });
    expect(all.items.map((i) => i.title)).toEqual(['Fattura n. P1']);
    const archive = await listArrivals(prisma, own, { days: 30, module: 'documents' });
    expect(archive.items.map((i) => i.title)).toEqual(['Fattura.pdf']);
  });

  it('pages without losing or repeating entries written at the same instant', async () => {
    const same = new Date(Date.now() - 2 * DAY);
    const total = ARRIVALS_LIMIT * 2 + 7;
    await prisma.sectorRecord.createMany({
      data: Array.from({ length: total }, (_, i) => ({
        orgId: org.other,
        feature: 'field_book',
        kind: 'treatment',
        title: `Voce ${i}`,
        createdBy: people.outside,
        createdAt: i % 3 === 0 ? same : new Date(same.getTime() - i * 1000),
      })),
    });
    await prisma.companyDocument.createMany({
      data: Array.from({ length: 5 }, (_, i) => ({
        orgId: org.other,
        title: `Documento ${i}`,
        category: 'altro',
        source: 'dashboard',
        createdAt: same,
      })),
    });
    const own = access({
      orgId: org.other,
      modules: [
        { id: 'field_book', label: 'Quaderno' },
        { id: 'documents', label: 'Archivio' },
      ],
    });
    const seen: string[] = [];
    const times: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 10; i += 1) {
      const page = await listArrivals(prisma, own, { days: 7, before });
      expect(page.items.length).toBeLessThanOrEqual(ARRIVALS_LIMIT);
      seen.push(...page.items.map((x) => x.id));
      times.push(...page.items.map((x) => x.at));
      if (!page.next) break;
      before = page.next;
    }
    expect(seen).toHaveLength(total + 5);
    expect(new Set(seen).size).toBe(total + 5);
    expect(times).toEqual([...times].sort().reverse());
    const mine = await listArrivals(prisma, own, { days: 7, person: people.outside });
    expect(mine.items.every((i) => i.module === 'field_book')).toBe(true);
  });

  it('refuses a period, a cursor or a filter it does not know', async () => {
    for (const q of ['?days=365', '?before=ieri', '?person=tutti', '?export=1']) {
      expect((await get(`/dashboard/arrivals${q}`, admin())).status).toBe(400);
    }
  });

  it('says which module could not be read, and shows the others', async () => {
    const broken = new Proxy(prisma, {
      get: (target, key) =>
        key === 'wasteSite' || key === 'wasteRegisterEntry'
          ? { findMany: () => Promise.reject(new Error('unreadable')) }
          : (Reflect.get(target, key) as unknown),
    });
    const own = access({
      modules: [
        { id: 'waste_records', label: 'Rifiuti' },
        { id: 'documents', label: 'Archivio' },
      ],
    });
    const errors: string[] = [];
    const note = (m: string) => errors.push(m);
    const data = await collectedPending(broken, own, note);
    expect(data.modules.find((m) => m.id === 'waste_records')).toMatchObject({
      failed: true,
      items: [],
    });
    expect(counts(data).ARCHIVE_REVIEW).toBe(2);
    const page = await listArrivals(broken, own, { days: 30 }, note);
    expect(page.failed).toEqual(['Rifiuti']);
    expect(page.items.length).toBeGreaterThan(0);
    expect(errors).toEqual(['waste_records', 'waste_records']);
  });
});
