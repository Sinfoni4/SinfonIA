/**
 * Fase 7B-2 (AGR-09): the register of loads and unloads, the stock and the temporary storage, the
 * FIRs checked against transporter and plant, the deliveries without FIR, and the deadlines they
 * put in the calendar of the company.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { toDeadlineView } from '../src/core/compliance/compliance.service.js';
import { addMonths } from '../src/core/pac/pac-review.js';
import { createRule } from '../src/core/pac/pac-rules.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { syncObligations } from '../src/core/waste/waste-deadlines.js';
import { stockOf } from '../src/core/waste/waste-stock.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type {
  RegisterEntryView,
  StockView,
  WasteDeliveryView,
  WasteFormView,
} from '../src/core/waste/waste-register.service.js';
import type { WasteOverview } from '../src/core/waste/waste.service.js';
import type { Prisma, PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const isoDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const dayOf = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('the stock of a site, first in first out', () => {
  const row = (movement: 'LOAD' | 'UNLOAD', on: string, q: number, number: number) => ({
    siteId: 's',
    typeId: 't',
    unit: 'KG' as const,
    movement,
    quantity: { toString: () => String(q) } as unknown as Prisma.Decimal,
    operationOn: dayOf(on),
    year: Number(on.slice(0, 4)),
    number,
  });

  it('counts what is in and keeps the date of the oldest waste still in', () => {
    const [line] = stockOf([
      row('LOAD', '2026-01-10', 100, 1),
      row('LOAD', '2026-03-01', 50, 2),
      row('UNLOAD', '2026-03-05', 120, 3),
    ]);
    expect(line.balance).toBe(30);
    expect(iso(line.oldestOn!)).toBe('2026-03-01');
  });

  it('has no oldest date when everything has left', () => {
    const [line] = stockOf([row('LOAD', '2026-01-10', 10, 1), row('UNLOAD', '2026-01-20', 10, 2)]);
    expect(line.balance).toBe(0);
    expect(line.oldestOn).toBeNull();
  });
});

describe.runIf(Boolean(DATABASE_URL))('register, FIR and deliveries of waste (Fase 7B-2)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', other: '' };
  const people = { farm: '', member: '', other: '', author: '' };
  const ids = {
    site: '',
    unconfirmed: '',
    oil: '',
    plant: '',
    oldPlant: '',
    transporter: '',
    circuit: '',
    otherSite: '',
  };

  const call = (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'MEMBER' = 'ADMIN',
  ) =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, role),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => ({
        status: res.statusCode,
        body: res.json<{ data?: unknown; error?: { code: string; message: string } }>(),
      }));
  const data = <T>(r: { body: { data?: unknown } }) => r.body.data as T;
  const farm = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const deadlineOf = (where: Prisma.ComplianceDeadlineWhereInput) =>
    prisma.complianceDeadline.findFirst({ where });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module: 'agri' })).id;
      await prisma.tenant.update({ where: { id }, data: { enabledFeatures: ['waste_records'] } });
      return id;
    };
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@waste7b2.local`, role })).id;
    org.farm = await tenant('Azienda registro rifiuti');
    org.other = await tenant('Altra azienda registro rifiuti');
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.other = await user(org.other, 'other');
    people.author = await user(org.other, 'platform-author');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3037',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-waste-7b2',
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

    const created = async (url: string, body: unknown, orgId = org.farm, userId = people.farm) => {
      const r = await call('POST', url, orgId, userId, body);
      expect(r.status, `${url}: ${JSON.stringify(r.body)}`).toBe(201);
      return data<{ id: string }>(r).id;
    };
    ids.site = await created('/waste/sites', {
      name: 'Centro aziendale (dato di prova)',
      storageCriterion: 'TIME',
    });
    ids.otherSite = await created(
      '/waste/sites',
      { name: 'Sede di un’altra azienda' },
      org.other,
      people.other,
    );
    ids.unconfirmed = await created('/waste/types', {
      siteId: ids.site,
      description: 'Teli agricoli (dato di prova)',
      proposedEer: '02 01 04',
      physicalState: 'SOLID',
    });
    ids.oil = await created('/waste/types', {
      siteId: ids.site,
      description: 'Olio esausto (dato di prova)',
      proposedEer: '13 02 05*',
      physicalState: 'LIQUID',
    });
    const confirm = await farm('POST', `/waste/types/${ids.oil}/confirm`, {
      eerCode: '13 02 05*',
      note: 'Scheda di sicurezza (dato di prova)',
    });
    expect(confirm.status).toBe(200);
    ids.plant = await created('/waste/partners', {
      kind: 'PLANT',
      name: 'Impianto di prova',
      authorizationNumber: 'AUT-1',
      authorizationExpiresOn: isoDay(400),
      operations: ['R13'],
      acceptedEer: ['13 02 05*'],
    });
    ids.oldPlant = await created('/waste/partners', {
      kind: 'PLANT',
      name: 'Impianto scaduto di prova',
      authorizationNumber: 'AUT-2',
      authorizationExpiresOn: isoDay(-200),
      operations: ['D15'],
      acceptedEer: ['15 01 02'],
    });
    ids.transporter = await created('/waste/partners', {
      kind: 'TRANSPORTER',
      name: 'Trasporti di prova',
      alboNumber: 'TS-1',
      alboCategories: ['4C', '5F'],
      alboExpiresOn: isoDay(30),
    });
    ids.circuit = await created('/waste/partners', {
      kind: 'CIRCUIT',
      name: 'Circuito di prova',
    });
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('writes only confirmed types in the register, numbered by site and year', async () => {
    const entry = (body: object) =>
      farm('POST', '/waste/register', {
        siteId: ids.site,
        movement: 'LOAD',
        unit: 'L',
        ...body,
      });
    const unconfirmed = await entry({
      typeId: ids.unconfirmed,
      operationOn: isoDay(-100),
      quantity: 10,
      unit: 'KG',
    });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error?.code).toBe('WASTE_TYPE_UNCONFIRMED');
    expect((await entry({ typeId: ids.oil, operationOn: isoDay(2), quantity: 5 })).status).toBe(
      400,
    );
    expect((await entry({ typeId: ids.oil, operationOn: isoDay(-1), quantity: 0 })).status).toBe(
      400,
    );
    const manualUnload = await entry({
      typeId: ids.oil,
      movement: 'UNLOAD',
      operationOn: isoDay(-1),
      quantity: 1,
    });
    expect(manualUnload.status).toBe(400);
    expect(manualUnload.body.error?.message).toMatch(/annotazione/);

    const first = await entry({ typeId: ids.oil, operationOn: isoDay(-100), quantity: '100' });
    const second = await entry({ typeId: ids.oil, operationOn: isoDay(-10), quantity: '50,5' });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const n1 = data<{ number: number; year: number }>(first);
    const n2 = data<{ number: number; year: number }>(second);
    if (n1.year === n2.year) expect(n2.number).toBe(n1.number + 1);

    const member = await call(
      'POST',
      '/waste/register',
      org.farm,
      people.member,
      {
        siteId: ids.site,
        typeId: ids.oil,
        movement: 'LOAD',
        operationOn: isoDay(-1),
        quantity: 1,
        unit: 'L',
      },
      'MEMBER',
    );
    expect(member.status).toBe(403);
    const otherSite = await entry({
      siteId: ids.otherSite,
      typeId: ids.oil,
      operationOn: isoDay(-1),
      quantity: 1,
    });
    expect(otherSite.status).toBe(404);

    const register = data<RegisterEntryView[]>(
      await farm('GET', `/waste/register?siteId=${ids.site}`),
    );
    expect(register).toHaveLength(2);
    expect(register[0]).toMatchObject({ eerCode: '13 02 05*', hazardous: true, unit: 'L' });
    const otherView = await call('GET', '/waste/register', org.other, people.other);
    expect(data<RegisterEntryView[]>(otherView)).toHaveLength(0);
  });

  it('never changes a line: it is voided once, with a reason', async () => {
    const r = await farm('POST', '/waste/register', {
      siteId: ids.site,
      typeId: ids.oil,
      movement: 'LOAD',
      operationOn: isoDay(-5),
      quantity: 3,
      unit: 'L',
      notes: 'Riga sbagliata (dato di prova)',
    });
    const id = data<{ id: string }>(r).id;
    await expect(
      prisma.wasteRegisterEntry.update({ where: { id }, data: { quantity: '30' } }),
    ).rejects.toThrow();
    expect((await farm('POST', `/waste/register/${id}/void`, { reason: '' })).status).toBe(400);
    expect(
      (await farm('POST', `/waste/register/${id}/void`, { reason: 'Quantità sbagliata' })).status,
    ).toBe(200);
    const again = await farm('POST', `/waste/register/${id}/void`, { reason: 'Di nuovo' });
    expect(again.status).toBe(409);
    const row = await prisma.wasteRegisterEntry.findUniqueOrThrow({ where: { id } });
    expect(row.voidReason).toBe('Quantità sbagliata');
    await expect(
      prisma.wasteRegisterEntry.update({ where: { id }, data: { voidReason: 'Altro motivo' } }),
    ).rejects.toThrow();
  });

  it('keeps the temporary storage of a site in the calendar, from the oldest waste', async () => {
    const stock = data<StockView[]>(await farm('GET', '/waste/stock'));
    const oil = stock.find((s) => s.typeId === ids.oil)!;
    expect(oil.balance).toBe('150.5');
    expect(oil.oldestOn).toBe(isoDay(-100));
    const due = iso(addMonths(dayOf(isoDay(-100)), 3));
    expect(oil.leaveBy).toBe(due);
    const deadline = await deadlineOf({ wasteSiteId: ids.site });
    expect(deadline).toMatchObject({ status: 'OPEN', category: 'RIFIUTI' });
    expect(iso(deadline!.dueDate)).toBe(due);
  });

  it('checks a FIR against plant and transporter before saving, then awaits the fourth copy', async () => {
    const fir = (body: object) =>
      farm('POST', '/waste/forms', {
        siteId: ids.site,
        typeId: ids.oil,
        number: `FIR-${run}-1`,
        transportOn: isoDay(-3),
        quantity: 120,
        unit: 'L',
        destinationOp: 'R13',
        transporterId: ids.transporter,
        plantId: ids.plant,
        ...body,
      });
    const noTransport = await fir({ transporterId: null });
    expect(noTransport.status).toBe(400);
    const warned = await fir({ plantId: ids.oldPlant });
    expect(warned.status).toBe(409);
    expect(warned.body.error?.code).toBe('WASTE_FORM_WARNINGS');
    expect(warned.body.error?.message).toMatch(/autorizzazione scaduta/);
    expect(warned.body.error?.message).toMatch(/non è tra quelli accettati/);
    expect(warned.body.error?.message).toMatch(/R13 non è tra quelle autorizzate/);

    const saved = await fir({});
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const { id, warnings } = data<{ id: string; warnings: string[] }>(saved);
    expect(warnings).toEqual([]);
    expect((await fir({})).status).toBe(409);

    const forms = data<WasteFormView[]>(await farm('GET', '/waste/forms'));
    expect(forms[0]).toMatchObject({ id, state: 'OPEN', eerCode: '13 02 05*', hazardous: true });
    expect(forms[0].returnDueOn).toBe(iso(addMonths(dayOf(isoDay(-3)), 3)));
    const unload = await prisma.wasteRegisterEntry.findFirstOrThrow({ where: { formId: id } });
    expect(unload).toMatchObject({ movement: 'UNLOAD', destinationOp: 'R13' });
    const linked = await farm('POST', `/waste/register/${unload.id}/void`, { reason: 'Prova' });
    expect(linked.status).toBe(409);
    expect(linked.body.error?.code).toBe('WASTE_ENTRY_LINKED');
    const deadline = await deadlineOf({ wasteFormId: id });
    expect(deadline).toMatchObject({ status: 'OPEN', category: 'RIFIUTI' });

    // 120 of the first 100 + 50.5: the oldest still in is now the second load.
    const oil = data<StockView[]>(await farm('GET', '/waste/stock')).find(
      (s) => s.typeId === ids.oil,
    )!;
    expect(oil.balance).toBe('30.5');
    expect(oil.oldestOn).toBe(isoDay(-10));
    const site = await deadlineOf({ wasteSiteId: ids.site });
    expect(iso(site!.dueDate)).toBe(iso(addMonths(dayOf(isoDay(-10)), 3)));

    // The fourth copy comes back with a smaller weight accepted.
    expect(
      (await farm('POST', `/waste/forms/${id}/return`, { returnedOn: isoDay(-5) })).status,
    ).toBe(400);
    const back = await farm('POST', `/waste/forms/${id}/return`, {
      returnedOn: isoDay(-1),
      acceptedQuantity: '118',
    });
    expect(back.status).toBe(200);
    expect(data<{ quantityDiffers: boolean }>(back).quantityDiffers).toBe(true);
    expect((await deadlineOf({ wasteFormId: id }))?.status).toBe('CLOSED');
    const cancel = await farm('POST', `/waste/forms/${id}/cancel`, { reason: 'Prova' });
    expect(cancel.status).toBe(409);

    const other = await call('POST', `/waste/forms/${id}/return`, org.other, people.other, {
      returnedOn: isoDay(-1),
    });
    expect(other.status).toBe(404);
  });

  it('cancels a FIR of a transport that did not happen, with its unload', async () => {
    const saved = await farm('POST', '/waste/forms', {
      siteId: ids.site,
      typeId: ids.oil,
      number: `FIR-${run}-2`,
      transportOn: isoDay(-1),
      quantity: 10,
      unit: 'L',
      destinationOp: 'R13',
      ownTransport: true,
      plantId: ids.plant,
      acceptWarnings: true,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const { id, warnings } = data<{ id: string; warnings: string[] }>(saved);
    expect(warnings.join(' ')).toMatch(/conto proprio/);
    const cancelled = await farm('POST', `/waste/forms/${id}/cancel`, {
      reason: 'Il trasporto non è avvenuto',
    });
    expect(cancelled.status).toBe(200);
    const unload = await prisma.wasteRegisterEntry.findFirstOrThrow({ where: { formId: id } });
    expect(unload.voidedAt).not.toBeNull();
    expect((await deadlineOf({ wasteFormId: id }))?.status).toBe('CLOSED');
  });

  it('writes a delivery without FIR to a circuit, with its receipt', async () => {
    const wrong = await farm('POST', '/waste/deliveries', {
      siteId: ids.site,
      typeId: ids.oil,
      partnerId: ids.transporter,
      deliveredOn: isoDay(-1),
      quantity: 5,
      unit: 'L',
    });
    expect(wrong.status).toBe(400);
    const saved = await farm('POST', '/waste/deliveries', {
      siteId: ids.site,
      typeId: ids.oil,
      partnerId: ids.circuit,
      deliveredOn: isoDay(-1),
      quantity: 5,
      unit: 'L',
      receiptNumber: 'R-1',
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const { id } = data<{ id: string }>(saved);
    const list = data<WasteDeliveryView[]>(await farm('GET', '/waste/deliveries'));
    expect(list[0]).toMatchObject({
      id,
      receiptNumber: 'R-1',
      partner: { name: 'Circuito di prova' },
    });
    const entry = await prisma.wasteRegisterEntry.findFirstOrThrow({ where: { deliveryId: id } });
    expect(entry.notes).toMatch(/Circuito di prova, ricevuta n\. R-1/);
    expect(
      (await farm('POST', `/waste/deliveries/${id}/cancel`, { reason: 'Errore' })).status,
    ).toBe(200);
    expect(
      (await prisma.wasteRegisterEntry.findUniqueOrThrow({ where: { id: entry.id } })).voidedAt,
    ).not.toBeNull();
  });

  it('puts the first expiry of a transporter in the calendar, closed when archived', async () => {
    const deadline = await deadlineOf({ wastePartnerId: ids.transporter });
    expect(deadline).toMatchObject({ status: 'OPEN', category: 'RIFIUTI' });
    expect(iso(deadline!.dueDate)).toBe(isoDay(30));
    expect(deadline!.title).toMatch(/iscrizione all’Albo: Trasporti di prova/);
    expect(toDeadlineView(deadline!, isoDay(0)).source).toEqual({
      kind: 'waste',
      id: ids.transporter,
    });
    const archived = await farm('POST', `/waste/partners/${ids.circuit}/archive`);
    expect(archived.status).toBe(200);
    const overview = data<WasteOverview>(await farm('GET', '/waste'));
    expect(overview.counts.openForms).toBe(0);
  });

  it('gives the partners saved before the 7B-2 their deadline, once', async () => {
    const sql = readFileSync(
      'prisma/migrations/20261231100000_waste_partner_deadlines/migration.sql',
      'utf8',
    );
    // Saved straight in the database, as the partners of the 7B-1: no deadline yet.
    const ROLLBACK = new Error('rollback');
    await prisma
      .$transaction(async (tx) => {
        const old = await tx.wastePartner.create({
          data: {
            orgId: org.farm,
            kind: 'PLANT',
            name: 'Impianto salvato prima (dato di prova)',
            authorizationExpiresOn: dayOf('2029-06-30'),
            agreementExpiresOn: dayOf('2027-03-31'),
            createdBy: people.farm,
          },
        });
        const archived = await tx.wastePartner.create({
          data: {
            orgId: org.farm,
            kind: 'TRANSPORTER',
            name: 'Trasportatore archiviato (dato di prova)',
            alboExpiresOn: dayOf('2027-01-31'),
            archivedAt: new Date(),
            createdBy: people.farm,
          },
        });
        await tx.$executeRawUnsafe(sql);
        await tx.$executeRawUnsafe(sql);
        const made = await tx.complianceDeadline.findMany({ where: { wastePartnerId: old.id } });
        expect(made).toHaveLength(1);
        expect(made[0]).toMatchObject({
          tenantId: org.farm,
          category: 'RIFIUTI',
          status: 'OPEN',
          title: 'Scadenza convenzione: Impianto salvato prima (dato di prova)',
        });
        expect(iso(made[0].dueDate)).toBe('2027-03-31');
        expect(await tx.complianceDeadline.count({ where: { wastePartnerId: archived.id } })).toBe(
          0,
        );
        // The transporter of this run already had its deadline: still only one.
        expect(
          await tx.complianceDeadline.count({ where: { wastePartnerId: ids.transporter } }),
        ).toBe(1);
        throw ROLLBACK;
      })
      .catch((e: unknown) => {
        if (e !== ROLLBACK) throw e;
      });
  });

  it('gives a published rule on waste a deadline of every year, once per year', async () => {
    const author = { userId: people.author };
    await expect(
      createRule(
        prisma,
        author,
        {
          code: `W-DL-${run}`,
          title: 'Scadenza con anno spostato',
          deadline: { label: 'MUD', day: 30, month: 4, yearShift: 1 },
        },
        'WASTE',
      ),
    ).rejects.toThrow(/ogni anno/);

    // Published inside a transaction never committed: the other tests never see the rule.
    const ROLLBACK = new Error('rollback');
    await prisma
      .$transaction(async (tx) => {
        const rule = await tx.pacRule.create({
          data: { code: `W-MUD-${run}`, domain: 'WASTE', createdBy: people.author },
        });
        const version = await tx.pacRuleVersion.create({
          data: {
            ruleId: rule.id,
            version: 1,
            title: 'MUD (dato di prova)',
            scope: 'WASTE_MUD',
            state: 'PUBLISHED',
            certainty: 'CONFIRMED',
            deadlineLabel: 'Comunicazione MUD',
            deadlineDay: 30,
            deadlineMonth: 4,
            createdBy: people.author,
          },
        });
        const actor = { orgId: org.farm, userId: people.farm };
        const today = '2026-12-10';
        const results = [{ versionId: version.id, outcome: 'APPLIES' }];
        expect(await syncObligations(tx, actor, results, today, new Date())).toBe(1);
        expect(await syncObligations(tx, actor, results, today, new Date())).toBe(0);
        const ob = await tx.wasteObligation.findFirstOrThrow({ where: { ruleId: rule.id } });
        expect(ob.year).toBe(2027);
        const dl = await tx.complianceDeadline.findFirstOrThrow({
          where: { wasteObligationId: ob.id },
        });
        expect(iso(dl.dueDate)).toBe('2027-04-30');
        expect(dl.certainty).toBe('CONFIRMED');
        expect(
          await syncObligations(
            tx,
            actor,
            [{ versionId: version.id, outcome: 'NOT_APPLICABLE' }],
            today,
            new Date(),
          ),
        ).toBe(0);
        throw ROLLBACK;
      })
      .catch((e: unknown) => {
        if (e !== ROLLBACK) throw e;
      });
    expect(await prisma.pacRule.findUnique({ where: { code: `W-MUD-${run}` } })).toBeNull();
  });
});
