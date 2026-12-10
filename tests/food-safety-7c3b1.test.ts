/**
 * Fase 7C-3b-1 (AGR-07): withdrawals and recalls of lots. The lots chosen and those proposed
 * forward (confirmed one by one), blocking only when confirmed, the customers to tell from the
 * outputs, the notice to the public for the direct sale, the term written with its source, the
 * communication to the authority that closes the reminder, the closing with warnings, the history
 * that never changes, the chat notices and the delegation «HACCP».
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { formatRecallOpened } from '../src/core/outbox/food-safety.handler.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type {
  RecallCandidate,
  RecallDetail,
  RecallSummary,
} from '../src/core/food-safety/food-recalls.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe.runIf(Boolean(DATABASE_URL))('food withdrawals and recalls (Fase 7C-3b-1)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { farm: '', member: '', caa: '' };
  const ids = { est: '', must: '', wine: '', gift: '', other: '', recall: '' };

  type Res = {
    status: number;
    body: { data?: unknown; error?: { code: string; message: string } };
  };
  const call = (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    orgId: string,
    userId: string,
    body?: unknown,
    role: 'ADMIN' | 'MEMBER' = 'ADMIN',
  ): Promise<Res> =>
    app
      .inject({
        method,
        url,
        headers: authHeaders(orgId, userId, role),
        ...(body === undefined ? {} : { payload: body as object }),
      })
      .then((res) => {
        let parsed: Res['body'] = {};
        try {
          parsed = res.json();
        } catch {
          parsed = {};
        }
        return { status: res.statusCode, body: parsed };
      });
  const data = <T>(r: Res) => r.body.data as T;
  const farm = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.farm, people.farm, body);
  const member = (method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) =>
    call(method, url, org.farm, people.member, body, 'MEMBER');
  const detail = async () =>
    data<RecallDetail>(await farm('GET', `/food-safety/recalls/${ids.recall}`));
  const delegation = async (operations: string[]) => {
    const g = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types: ['food_safety'] },
        operations: operations as never,
        validUntil: new Date(Date.now() + 30 * DAY),
      },
    });
    await prisma.accessGrantBeneficiary.create({
      data: { grantId: g.id, userId: people.caa, status: 'ACTIVE' },
    });
    return g.id;
  };
  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Cantina richiami ${run}`, module: 'agri' })).id;
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['food_safety'] },
    });
    org.caa = (await tenants.createTenant({ name: `CAA richiami ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@food7c3b1.local`, role })).id;
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.caa = await user(org.caa, 'caa');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3042',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-food-7c3b1',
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

    // Must (L) → wine (bottles) → gift packs; the wine went to a customer and to the direct sale,
    // the packs to another customer without VAT.
    ids.est = data<{ id: string }>(
      await farm('POST', '/food-safety/establishments', {
        name: 'Cantina (dato di prova)',
        activities: ['PROCESSING', 'DIRECT_SALE'],
      }),
    ).id;
    const lot = async (code: string, unit: string, quantity: string) => {
      const res = await farm('POST', '/food-safety/lots', {
        establishmentId: ids.est,
        code: `${code}-${run}`,
        product: `${code} (dato di prova)`,
        producedOn: iso(Date.now() - 10 * DAY),
        quantity,
        unit,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return data<{ id: string }>(res).id;
    };
    ids.must = await lot('MOSTO', 'L', '900');
    ids.wine = await lot('VINO', 'PIECES', '600');
    ids.gift = await lot('CONF', 'PACKS', '20');
    ids.other = await lot('ALTRO', 'KG', '10');
    const moves: Array<[string, string, object]> = [
      [
        ids.must,
        'inputs',
        {
          kind: 'SUPPLIER',
          supplierName: 'Viticoltore (dato di prova)',
          supplierLot: `UVA-${run}`,
          receivedOn: iso(Date.now() - 11 * DAY),
          quantity: '1200',
          unit: 'KG',
        },
      ],
      [
        ids.wine,
        'inputs',
        {
          kind: 'LOT',
          sourceLotId: ids.must,
          receivedOn: iso(Date.now() - 9 * DAY),
          quantity: '450',
        },
      ],
      [
        ids.gift,
        'inputs',
        {
          kind: 'LOT',
          sourceLotId: ids.wine,
          receivedOn: iso(Date.now() - 8 * DAY),
          quantity: '40',
        },
      ],
      [
        ids.wine,
        'outputs',
        {
          kind: 'CUSTOMER',
          customerName: 'Enoteca (dato di prova)',
          customerVat: '01234567890',
          shippedOn: iso(Date.now() - 7 * DAY),
          quantity: '100',
        },
      ],
      [
        ids.wine,
        'outputs',
        {
          kind: 'CUSTOMER',
          customerName: 'ENOTECA (dato di prova)',
          customerVat: '01234567890',
          shippedOn: iso(Date.now() - 6 * DAY),
          quantity: '20',
        },
      ],
      [
        ids.wine,
        'outputs',
        { kind: 'DIRECT_SALE', shippedOn: iso(Date.now() - 5 * DAY), quantity: '35' },
      ],
      [
        ids.gift,
        'outputs',
        {
          kind: 'CUSTOMER',
          customerName: 'Bottega (dato di prova)',
          shippedOn: iso(Date.now() - 4 * DAY),
          quantity: '12',
        },
      ],
    ];
    for (const [lotId, kind, body] of moves) {
      const res = await farm('POST', `/food-safety/lots/${lotId}/${kind}`, body);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('proposes the lots forward, opens a withdrawal and blocks only the lots confirmed', async () => {
    const candidates = await farm('GET', `/food-safety/recalls/candidates?lotIds=${ids.must}`);
    expect(candidates.status, JSON.stringify(candidates.body)).toBe(200);
    const proposed = data<RecallCandidate[]>(candidates);
    expect(proposed.map((c) => [c.lot.code, c.via.code])).toEqual([
      [`VINO-${run}`, `MOSTO-${run}`],
      [`CONF-${run}`, `VINO-${run}`],
    ]);

    // A member sees nothing and opens nothing.
    expect((await member('GET', '/food-safety/recalls')).status).toBe(403);
    const refused = await member('POST', '/food-safety/recalls', {
      kind: 'WITHDRAWAL',
      reason: 'Prova',
      lots: [{ lotId: ids.must }],
    });
    expect(refused.status).toBe(403);
    // Nothing without a lot, a kind or a reason.
    expect(
      (
        await farm('POST', '/food-safety/recalls', {
          kind: 'WITHDRAWAL',
          reason: 'x',
          lots: [{ lotId: ids.must }],
        })
      ).status,
    ).toBe(400);

    const opened = await farm('POST', '/food-safety/recalls', {
      kind: 'WITHDRAWAL',
      reason: 'Solfiti oltre il limite dichiarato (dato di prova)',
      lots: [{ lotId: ids.must }, { lotId: ids.wine, viaLotId: ids.must }],
      blockLotIds: [ids.wine],
      supplierLot: `UVA-${run}`,
      supplierVat: 'it 01234567891',
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const made = data<{ id: string; number: number; year: number; blocked: number }>(opened);
    ids.recall = made.id;
    expect(made.number).toBe(1);
    expect(made.blocked).toBe(1);
    const [must, wine] = await Promise.all([
      prisma.foodLot.findUniqueOrThrow({ where: { id: ids.must } }),
      prisma.foodLot.findUniqueOrThrow({ where: { id: ids.wine } }),
    ]);
    expect(must.state).toBe('ACTIVE');
    expect(wine.state).toBe('BLOCKED');
    const blockEvent = await prisma.foodLotEvent.findFirstOrThrow({
      where: { lotId: ids.wine, eventType: 'BLOCKED' },
    });
    expect(blockEvent.reason).toContain(`Ritiro R 1/${made.year}`);

    const deadline = await prisma.complianceDeadline.findUniqueOrThrow({
      where: { foodRecallId: ids.recall },
    });
    expect(deadline.certainty).toBe('TO_VERIFY');
    expect(deadline.status).toBe('OPEN');
    expect(deadline.category).toBe('HACCP');
    expect(
      await prisma.outboxMessage.count({
        where: { tenantId: org.farm, eventType: 'FOOD_RECALL_OPENED' },
      }),
    ).toBe(1);
    const recall = await prisma.foodRecall.findUniqueOrThrow({ where: { id: ids.recall } });
    expect(recall.supplierVat).toBe('IT01234567891');
  });

  it('lists the customers to tell from the outputs and proposes the next lot', async () => {
    let d = await detail();
    expect(d.lots.map((l) => l.code).sort()).toEqual([`MOSTO-${run}`, `VINO-${run}`].sort());
    expect(d.lotRows.find((l) => l.lot.id === ids.wine)?.via?.code).toBe(`MOSTO-${run}`);
    expect(d.proposed.map((p) => p.lot.code)).toEqual([`CONF-${run}`]);
    // The same customer by VAT, whatever the spelling; the direct sale as a notice to the public.
    expect(d.recipients.map((r) => [r.kind, r.customerVat, r.shipments.length])).toEqual([
      ['CUSTOMER', '01234567890', 2],
      ['PUBLIC', null, 1],
    ]);
    expect(d.recipients[0].shipments[0]).toMatchObject({ lotCode: `VINO-${run}`, unit: 'PIECES' });
    expect(d.toNotify).toBe(2);
    expect(d.warnings).toEqual(
      expect.arrayContaining([
        '1 cliente ancora da avvisare',
        'Avviso al pubblico per la vendita diretta non ancora registrato',
        'Nessuna comunicazione all’autorità registrata',
      ]),
    );

    const added = await farm('POST', `/food-safety/recalls/${ids.recall}/lots`, {
      lots: [{ lotId: ids.gift, viaLotId: ids.wine }],
      blockLotIds: [],
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(data<{ added: number; blocked: number }>(added)).toEqual({ added: 1, blocked: 0 });
    d = await detail();
    expect(d.proposed).toEqual([]);
    expect(d.recipients.map((r) => r.customerName)).toEqual([
      'Bottega (dato di prova)',
      'Enoteca (dato di prova)',
      null,
    ]);
    // Blocked later, when the person confirms it.
    const blocked = await farm('POST', `/food-safety/recalls/${ids.recall}/block`, {
      lotIds: [ids.gift, ids.wine],
    });
    expect(data<{ blocked: number }>(blocked).blocked).toBe(1);
    expect((await prisma.foodLot.findUniqueOrThrow({ where: { id: ids.gift } })).state).toBe(
      'BLOCKED',
    );
    // A lot of the recall can be voided with a reason, never the last one.
    const row = d.lotRows.find((l) => l.lot.id === ids.gift)!;
    const voided = await farm('POST', `/food-safety/recall-lots/${row.id}/void`, {
      reason: 'Scelto per errore (dato di prova)',
    });
    expect(voided.status, JSON.stringify(voided.body)).toBe(200);
    d = await detail();
    expect(d.recipients.some((r) => r.customerName === 'Bottega (dato di prova)')).toBe(false);
    expect(d.proposed.map((p) => p.lot.code)).toEqual([`CONF-${run}`]);
    await farm('POST', `/food-safety/recalls/${ids.recall}/lots`, {
      lots: [{ lotId: ids.gift, viaLotId: ids.wine }],
    });
  });

  it('records whom it told, by VAT or name, and the notice to the public', async () => {
    const noChannel = await farm('POST', `/food-safety/recalls/${ids.recall}/notices`, {
      kind: 'CUSTOMER',
      customerName: 'Enoteca (dato di prova)',
      notifiedOn: today(),
      notifiedBy: 'Mario (dato di prova)',
    });
    expect(noChannel.status).toBe(400);
    const future = await farm('POST', `/food-safety/recalls/${ids.recall}/notices`, {
      kind: 'CUSTOMER',
      customerName: 'Enoteca (dato di prova)',
      notifiedOn: iso(Date.now() + 3 * DAY),
      notifiedBy: 'Mario (dato di prova)',
      channel: 'PHONE',
    });
    expect(future.status).toBe(400);
    const told = await farm('POST', `/food-safety/recalls/${ids.recall}/notices`, {
      kind: 'CUSTOMER',
      customerName: 'Enoteca Rossi (dato di prova)',
      customerVat: '01234567890',
      notifiedOn: today(),
      notifiedBy: 'Mario (dato di prova)',
      channel: 'PEC',
    });
    expect(told.status, JSON.stringify(told.body)).toBe(201);
    const shop = await farm('POST', `/food-safety/recalls/${ids.recall}/notices`, {
      kind: 'CUSTOMER',
      customerName: ' bottega (DATO DI PROVA) ',
      notifiedOn: today(),
      notifiedBy: 'Mario (dato di prova)',
      channel: 'IN_PERSON',
    });
    expect(shop.status, JSON.stringify(shop.body)).toBe(201);
    const exposed = await farm('POST', `/food-safety/recalls/${ids.recall}/notices`, {
      kind: 'PUBLIC',
      notifiedOn: today(),
      notifiedBy: 'Anna (dato di prova)',
    });
    expect(exposed.status, JSON.stringify(exposed.body)).toBe(201);
    let d = await detail();
    expect(d.toNotify).toBe(0);
    expect(d.recipients.every((r) => r.noticeIds.length === 1)).toBe(true);

    const voided = await farm(
      'POST',
      `/food-safety/recall-notices/${data<{ id: string }>(exposed).id}/void`,
      { reason: 'Avviso non ancora esposto (dato di prova)' },
    );
    expect(voided.status).toBe(200);
    d = await detail();
    expect(d.toNotify).toBe(1);
    expect(d.notices.find((n) => n.kind === 'PUBLIC')?.voidReason).toContain('non ancora esposto');
  });

  it('turns a withdrawal into a recall, never back', async () => {
    const turned = await farm('POST', `/food-safety/recalls/${ids.recall}/escalate`, {
      reason: 'Il vino è già arrivato ai consumatori (dato di prova)',
    });
    expect(turned.status, JSON.stringify(turned.body)).toBe(200);
    expect(data<{ kind: string }>(turned).kind).toBe('RECALL');
    expect(
      (
        await farm('POST', `/food-safety/recalls/${ids.recall}/escalate`, {
          reason: 'Ancora (dato di prova)',
        })
      ).status,
    ).toBe(409);
    await expect(
      prisma.foodRecall.update({ where: { id: ids.recall }, data: { kind: 'WITHDRAWAL' } }),
    ).rejects.toThrow(/never goes back|permission denied/);
    const deadline = await prisma.complianceDeadline.findUniqueOrThrow({
      where: { foodRecallId: ids.recall },
    });
    expect(deadline.title).toMatch(/^Richiamo R 1\//);
  });

  it('takes the term only with its source, and the authority closes the reminder', async () => {
    const deadline = await prisma.complianceDeadline.findUniqueOrThrow({
      where: { foodRecallId: ids.recall },
    });
    // In Scadenze it cannot be confirmed by hand: the term is written in the recall.
    const byHand = await farm('POST', `/compliance/deadlines/${deadline.id}/certainty`, {
      certainty: 'CONFIRMED',
    });
    expect(byHand.status).toBeGreaterThanOrEqual(400);
    expect(byHand.status).toBeLessThan(500);

    expect(
      (
        await farm('PUT', `/food-safety/recalls/${ids.recall}/deadline`, {
          deadlineOn: iso(Date.now() + 2 * DAY),
          source: '',
        })
      ).status,
    ).toBe(400);
    const set = await farm('PUT', `/food-safety/recalls/${ids.recall}/deadline`, {
      deadlineOn: iso(Date.now() + 2 * DAY),
      source: 'Richiesta scritta dell’ASL (dato di prova)',
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    let row = await prisma.complianceDeadline.findUniqueOrThrow({ where: { id: deadline.id } });
    expect(row.certainty).toBe('CONFIRMED');
    expect(row.verifiedBy).toBe(people.farm);
    expect(row.dueDate.toISOString().slice(0, 10)).toBe(iso(Date.now() + 2 * DAY));

    const sent = await farm('POST', `/food-safety/recalls/${ids.recall}/authorities`, {
      authority: 'ASL di prova (dato di prova)',
      sentOn: today(),
      sentBy: 'Mario (dato di prova)',
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    row = await prisma.complianceDeadline.findUniqueOrThrow({ where: { id: deadline.id } });
    expect(row.status).toBe('CLOSED');
    const voided = await farm(
      'POST',
      `/food-safety/recall-authorities/${data<{ id: string }>(sent).id}/void`,
      { reason: 'Inviata al destinatario sbagliato (dato di prova)' },
    );
    expect(voided.status).toBe(200);
    row = await prisma.complianceDeadline.findUniqueOrThrow({ where: { id: deadline.id } });
    expect(row.status).toBe('OPEN');
    await farm('POST', `/food-safety/recalls/${ids.recall}/authorities`, {
      authority: 'ASL di prova (dato di prova)',
      sentOn: today(),
      sentBy: 'Mario (dato di prova)',
    });
    expect(
      (await prisma.complianceDeadline.findUniqueOrThrow({ where: { id: deadline.id } })).status,
    ).toBe('CLOSED');
  });

  it('closes with the outcome and where the product went; what is missing is a warning', async () => {
    const noNotes = await farm('POST', `/food-safety/recalls/${ids.recall}/close`, {
      outcome: 'Prodotto rientrato (dato di prova)',
      destination: 'OTHER',
    });
    expect(noNotes.status).toBe(400);
    const closed = await farm('POST', `/food-safety/recalls/${ids.recall}/close`, {
      outcome: 'Prodotto rientrato quasi tutto (dato di prova)',
      destination: 'DESTROYED',
    });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(data<{ warnings: string[] }>(closed).warnings).toEqual([
      'Avviso al pubblico per la vendita diretta non ancora registrato',
    ]);
    const d = await detail();
    expect(d.state).toBe('CLOSED');
    expect(d.proposed).toEqual([]);
    expect(d.events.map((e) => e.eventType)).toEqual(
      expect.arrayContaining([
        'OPENED',
        'LOT_ADDED',
        'LOT_BLOCKED',
        'ESCALATED',
        'NOTICE',
        'AUTHORITY',
        'CLOSED',
      ]),
    );
    expect(d.events.at(-1)?.note).toContain('Chiuso con: Avviso al pubblico');
    // A closed recall takes nothing more, and never changes again.
    const late = await farm('POST', `/food-safety/recalls/${ids.recall}/notices`, {
      kind: 'PUBLIC',
      notifiedOn: today(),
      notifiedBy: 'Anna (dato di prova)',
    });
    expect(late.status).toBe(409);
    await expect(
      prisma.foodRecall.update({ where: { id: ids.recall }, data: { outcome: 'altro' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    expect(
      await prisma.outboxMessage.count({
        where: { tenantId: org.farm, eventType: 'FOOD_RECALL_CLOSED' },
      }),
    ).toBe(1);
    const list = data<RecallSummary[]>(await farm('GET', '/food-safety/recalls?state=CLOSED'));
    expect(list.map((r) => r.id)).toEqual([ids.recall]);
    expect(list[0].authoritySent).toBe(true);
  });

  it('never deletes a recall, its rows or its history', async () => {
    await expect(prisma.foodRecall.delete({ where: { id: ids.recall } })).rejects.toThrow(
      /never deleted|permission denied/,
    );
    const lot = await prisma.foodRecallLot.findFirstOrThrow({ where: { recallId: ids.recall } });
    await expect(prisma.foodRecallLot.delete({ where: { id: lot.id } })).rejects.toThrow(
      /never deleted|permission denied/,
    );
    const notice = await prisma.foodRecallNotice.findFirstOrThrow({
      where: { recallId: ids.recall },
    });
    await expect(
      prisma.foodRecallNotice.update({ where: { id: notice.id }, data: { notifiedBy: 'altri' } }),
    ).rejects.toThrow(/never changes|permission denied/);
    const event = await prisma.foodRecallEvent.findFirstOrThrow({
      where: { recallId: ids.recall },
    });
    await expect(
      prisma.foodRecallEvent.update({ where: { id: event.id }, data: { note: 'altro' } }),
    ).rejects.toThrow(/never changes|permission denied/);
  });

  it('lets a delegation «HACCP» read with READ and open with UPDATE; the Mini App reads', async () => {
    const readOnly = await delegation(['READ']);
    const list = await call('GET', `/grants/${readOnly}/food-safety/recalls`, org.caa, people.caa);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const seen = data<RecallDetail>(
      await call(
        'GET',
        `/grants/${readOnly}/food-safety/recalls/${ids.recall}`,
        org.caa,
        people.caa,
      ),
    );
    expect(seen.openedBy).toBeNull();
    const refused = await call(
      'POST',
      `/grants/${readOnly}/food-safety/recalls`,
      org.caa,
      people.caa,
      {
        kind: 'WITHDRAWAL',
        reason: 'Prova delega (dato di prova)',
        lots: [{ lotId: ids.other }],
      },
    );
    expect(refused.status).toBe(403);
    const writing = await delegation(['READ', 'UPDATE']);
    const made = await call('POST', `/grants/${writing}/food-safety/recalls`, org.caa, people.caa, {
      kind: 'WITHDRAWAL',
      reason: 'Etichetta errata (dato di prova)',
      lots: [{ lotId: ids.other }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const second = await prisma.foodRecall.findUniqueOrThrow({
      where: { id: data<{ id: string }>(made).id },
    });
    expect(second.actorOrgId).toBe(org.caa);
    expect(second.number).toBe(2);

    const toNotify = await farm('GET', '/food-safety/recalls/to-notify');
    expect(toNotify.status).toBe(200);
    expect(data<Array<{ id: string; lots: string[] }>>(toNotify)).toEqual([
      expect.objectContaining({ id: second.id, lots: [`ALTRO-${run}`] }),
    ]);

    // Another company never reaches these recalls.
    const stranger = await call('GET', `/food-safety/recalls/${ids.recall}`, org.caa, people.caa);
    expect([403, 404]).toContain(stranger.status);
  });

  it('writes the chat notice without telling anyone outside', () => {
    const text = formatRecallOpened({
      kind: 'RECALL',
      year: 2026,
      number: 3,
      reason: 'Corpo estraneo (dato di prova)',
      lots: ['A1', 'B2'],
    });
    expect(text).toContain('Richiamo R 3/2026 aperto');
    expect(text).toContain('Lotti: A1, B2');
    expect(text).toContain('SinfonIA non avvisa clienti né autorità');
  });
});
