/**
 * Fase ART-A1-2a (ART-32): the tables of the excise refund rates and the fuel suppliers in the
 * platform console. A table is loaded from a file as a draft, goes to review only if it passes the
 * checks, is published by another person and replaces the published one of its quarter; once sent
 * to review it never changes. Dati di prova.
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
import { calculateRefund } from '../src/core/excise/excise-engine.js';
import {
  changeRateTableState,
  deleteRateDraft,
  getRateTable,
  importRateTable,
  listRateTables,
  publishedRateTable,
} from '../src/core/excise/excise-rate-tables.service.js';
import {
  createSupplier,
  listSuppliers,
  normalizeVat,
  setSupplierArchived,
  updateSupplier,
} from '../src/core/excise/excise-suppliers.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`./fixtures/excise/${name}`, import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >;

describe('fuel supplier VAT numbers', () => {
  it('are kept in upper case without spaces, an Italian one without «IT»', () => {
    expect(normalizeVat(' it 02261650275 ')).toBe('02261650275');
    expect(normalizeVat('de-123.456.789')).toBe('DE123456789');
  });
});

describe.runIf(Boolean(DATABASE_URL))('excise rate tables and suppliers with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  // A quarter of its own for each run: far years nobody else uses.
  const year = 3000 + Math.floor(Math.random() * 6000);
  const QUARTER = `${year}-Q3`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const people = { author: '', validator: '', admin: '' };
  let org = '';

  /** The table of the 3rd quarter of 2026, moved to the quarter of this run. */
  const table = (over: Record<string, unknown> = {}) => {
    const q3 = fixture('rates-2026-q3.json');
    const rows = (q3.rows as Array<Record<string, string>>).map((r) => ({
      ...r,
      from: r.from.replace('2026', String(year)),
      to: r.to.replace('2026', String(year)),
    }));
    return { ...q3, quarter: QUARTER, rows, ...over };
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org = (await tenants.createTenant({ name: `Confartigianato A1-2a ${run}`, module: 'artisan' }))
      .id;
    const user = async (name: string) =>
      (await users.createUser(org, { email: `${name}-${run}@accise.local`, role: 'ADMIN' })).id;
    people.author = await user('author');
    people.validator = await user('validator');
    people.admin = await user('admin');

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3031',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-excise-a1-2a',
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
    await prisma?.exciseRateTable.deleteMany({ where: { quarter: QUARTER, state: 'DRAFT' } });
    await app?.close();
    await prisma?.$disconnect();
  });

  it('is for the platform console only', async () => {
    for (const url of ['/platform/excise/rate-tables', '/platform/excise/suppliers']) {
      const res = await app.inject({
        method: 'GET',
        url,
        headers: authHeaders(org, people.admin, 'ADMIN'),
      });
      expect([401, 403]).toContain(res.statusCode);
    }
  });

  it('refuses a file that is not a table of rates', async () => {
    const author = { userId: people.author };
    await expect(importRateTable(prisma, author, { quarter: 'Q3' })).rejects.toThrow(
      /File non valido/,
    );
    await expect(
      importRateTable(prisma, author, table({ rows: [{ quadro: 'A-1' }] })),
    ).rejects.toThrow(/File non valido \(rows\.0/);
    const floats = table();
    (floats.rows as Array<Record<string, unknown>>)[0].refundPer1000L = 219.68;
    await expect(importRateTable(prisma, author, floats)).rejects.toThrow(/File non valido/);
  });

  let v1 = '';
  let v2 = '';

  it('loads a draft with its history; an incoherent one cannot go to review', async () => {
    const author = { userId: people.author };
    const bad = table();
    (bad.rows as Array<Record<string, string>>)[1].refundPer1000L = '269.69';
    const loaded = await importRateTable(prisma, author, bad);
    expect(loaded).toMatchObject({ quarter: QUARTER, version: 1 });
    expect(loaded.problems.join()).toMatch(/non è l’accisa 672.90 meno/);
    await expect(
      changeRateTableState(prisma, author, loaded.id, { to: 'IN_REVIEW' }),
    ).rejects.toThrow(/non supera i controlli/);
    await deleteRateDraft(prisma, author, loaded.id);

    // A deleted draft leaves its number free: it was never reviewed.
    const good = await importRateTable(prisma, author, table());
    expect(good).toMatchObject({ version: 1, problems: [] });
    v1 = good.id;
    const detail = await getRateTable(prisma, author, v1);
    expect(detail).toMatchObject({
      state: 'DRAFT',
      verified: false,
      reducedRatePer1000L: '403.22',
      createdBy: `author-${run}@accise.local`,
      isAuthor: true,
      next: [{ to: 'IN_REVIEW', reason: false }],
    });
    expect(detail.rows).toHaveLength(5);
    expect(detail.rows[0]).toMatchObject({
      quadro: 'A-1',
      productLabel: 'Gasolio o HVO non conforme',
    });
    expect(detail.events.map((e) => e.toState)).toEqual(['DRAFT']);
  });

  it('is published only by another person, and then never changes', async () => {
    const author = { userId: people.author };
    const validator = { userId: people.validator };
    await expect(changeRateTableState(prisma, author, v1, { to: 'PUBLISHED' })).rejects.toThrow(
      /non si passa/,
    );
    await changeRateTableState(prisma, author, v1, { to: 'IN_REVIEW' });
    await expect(changeRateTableState(prisma, author, v1, { to: 'PUBLISHED' })).rejects.toThrow(
      /serve un’altra persona/,
    );
    expect((await getRateTable(prisma, author, v1)).next.map((n) => n.to)).toEqual(['DRAFT']);
    await expect(changeRateTableState(prisma, validator, v1, { to: 'DRAFT' })).rejects.toThrow(
      /motivo/,
    );
    await expect(deleteRateDraft(prisma, author, v1)).rejects.toThrow(/Solo una bozza/);
    // The database refuses a change of the content too.
    await expect(
      prisma.exciseRateTable.update({ where: { id: v1 }, data: { verified: true } }),
    ).rejects.toThrow();

    await changeRateTableState(prisma, validator, v1, { to: 'PUBLISHED' });
    const published = await publishedRateTable(prisma, QUARTER);
    expect(published).toMatchObject({ quarter: QUARTER, version: 1, verified: false });
    // The engine works on the published table as on the file it came from.
    const r = calculateRefund(
      {
        quarter: QUARTER,
        lines: [
          {
            id: 'x',
            plate: 'AA000AA',
            product: 'DIESEL',
            refuelDate: `${year}-07-03`,
            liters: '664.92',
            dateRule: 'REFUEL',
          },
        ],
        vehicles: [{ plate: 'AA000AA', euroClass: 6, maxMassKg: 44000 }],
      },
      published!,
    );
    expect(r.rows[0]).toMatchObject({ quadro: 'A-1', refund: '146.07' });
  });

  it('a new version replaces the published one of its quarter', async () => {
    const author = { userId: people.author };
    const validator = { userId: people.validator };
    const verified = await importRateTable(
      prisma,
      validator,
      table({ verified: true, source: 'Informativa ADM di prova' }),
    );
    v2 = verified.id;
    await changeRateTableState(prisma, validator, v2, { to: 'IN_REVIEW' });
    await changeRateTableState(prisma, author, v2, { to: 'PUBLISHED' });
    const list = (await listRateTables(prisma)).filter((t) => t.quarter === QUARTER);
    expect(list.map((t) => [t.version, t.state])).toEqual([
      [2, 'PUBLISHED'],
      [1, 'SUPERSEDED'],
    ]);
    expect((await publishedRateTable(prisma, QUARTER))?.verified).toBe(true);
    const old = await getRateTable(prisma, author, v1);
    expect(old.events.map((e) => e.toState)).toEqual([
      'DRAFT',
      'IN_REVIEW',
      'PUBLISHED',
      'SUPERSEDED',
    ]);
    expect(old.events[3].reason).toBe('Sostituita dalla versione 2');
    await expect(
      prisma.exciseRateTableEvent.updateMany({ where: { tableId: v1 }, data: { reason: 'x' } }),
    ).rejects.toThrow();
    // Two published versions of one quarter are refused by the database too.
    await expect(
      prisma.exciseRateTable.update({ where: { id: v1 }, data: { state: 'PUBLISHED' } }),
    ).rejects.toThrow();
    const logged = await prisma.platformAuditLog.findMany({
      where: {
        actorUserId: { in: [people.author, people.validator] },
        action: { startsWith: 'EXCISE_RATES' },
      },
    });
    expect(new Set(logged.map((l) => l.action))).toEqual(
      new Set([
        'EXCISE_RATES_CREATED',
        'EXCISE_RATES_DELETED',
        'EXCISE_RATES_SUBMITTED',
        'EXCISE_RATES_PUBLISHED',
      ]),
    );
  });

  it('a rejected version needs a reason and stays in the history', async () => {
    const author = { userId: people.author };
    const validator = { userId: people.validator };
    const t = await importRateTable(prisma, author, table());
    await changeRateTableState(prisma, author, t.id, { to: 'IN_REVIEW' });
    await expect(changeRateTableState(prisma, validator, t.id, { to: 'REJECTED' })).rejects.toThrow(
      /motivo/,
    );
    await changeRateTableState(prisma, validator, t.id, {
      to: 'REJECTED',
      reason: 'Importi da ricontrollare sull’informativa',
    });
    const detail = await getRateTable(prisma, validator, t.id);
    expect(detail).toMatchObject({ state: 'REJECTED', next: [] });
    expect((await publishedRateTable(prisma, QUARTER))?.version).toBe(2);
  });

  it('keeps one catalog of suppliers, archived and never deleted', async () => {
    const actor = { userId: people.author };
    const vat = String(10_000_000_000 + Math.floor(Math.random() * 89_999_999_999)).slice(0, 11);
    await expect(
      createSupplier(prisma, actor, { name: 'Distributore', vatNumber: '123', plantType: 'ROAD' }),
    ).rejects.toThrow(/Partita IVA non valida/);
    await expect(
      createSupplier(prisma, actor, {
        name: 'Distributore',
        vatNumber: vat,
        plantType: 'ROAD',
        dateRule: 'EDAS',
      }),
    ).rejects.toThrow(/impianto stradale/);

    const road = await createSupplier(prisma, actor, {
      name: `Stazione di prova ${run}`,
      vatNumber: `IT${vat}`,
      plantType: 'ROAD',
    });
    expect(road).toMatchObject({ vatNumber: vat, dateRule: 'REFUEL', archived: false });
    await expect(
      createSupplier(prisma, actor, { name: 'Doppio', vatNumber: vat, plantType: 'ROAD' }),
    ).rejects.toThrow(/Esiste già/);

    const priv = await updateSupplier(prisma, actor, road.id, {
      name: `Consorzio di prova ${run}`,
      vatNumber: vat,
      plantType: 'PRIVATE',
    });
    expect(priv).toMatchObject({ plantType: 'PRIVATE', dateRule: 'EDAS' });

    await setSupplierArchived(prisma, actor, road.id, true);
    expect((await listSuppliers(prisma)).some((s) => s.id === road.id)).toBe(false);
    expect(
      (await listSuppliers(prisma, { archived: true })).find((s) => s.id === road.id)?.archived,
    ).toBe(true);
    await setSupplierArchived(prisma, actor, road.id, false);
    expect((await listSuppliers(prisma)).some((s) => s.id === road.id)).toBe(true);
    // The database refuses a road station that counts the e-DAS.
    await expect(
      prisma.exciseSupplier.update({
        where: { id: road.id },
        data: { plantType: 'ROAD', dateRule: 'EDAS' },
      }),
    ).rejects.toThrow();
  });
});
