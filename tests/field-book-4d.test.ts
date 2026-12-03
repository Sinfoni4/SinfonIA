/**
 * Fase 4D (QD-03, QD-05, QD-06, regola 9): deterministic checks of the values of the field book.
 * A date after today or a minimum temperature over the maximum is not saved; a dose per hectare
 * without the area and an irrigation with neither volume nor duration stay «incompleta»; entries
 * written late, possible copies, a harvest before the sowing and a treatment in quintals or tonnes
 * are shown «da verificare». No dose, interval or nitrates limit is inferred.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { todayInRome } from '../src/core/compliance/compliance.dates.js';
import { LATE_ENTRY_DAYS } from '../src/core/land/field-book-link.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { incompleteReasons, PER_HECTARE_REASON } from '../src/core/sector/register-review.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { FIELD_BOOK_RECORDS } from '../src/modules/sector-records.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const kindOf = (kind: string) => FIELD_BOOK_RECORDS.find((k) => k.kind === kind)!;

describe('checks of the values of the field book (Fase 4D)', () => {
  it('keeps only what has been done in the register', () => {
    expect(FIELD_BOOK_RECORDS.every((k) => k.pastOnly)).toBe(true);
    expect(LATE_ENTRY_DAYS).toBe(30);
  });

  it('wants the area of a dose per hectare', () => {
    const treatment = kindOf('treatment');
    expect(incompleteReasons(treatment, { quantity: 2, unit: 'l_ha' })).toEqual([
      PER_HECTARE_REASON,
    ]);
    expect(incompleteReasons(treatment, { quantity: 2, unit: 'l_ha', area: 1.5 })).toEqual([]);
    // A total quantity needs no area.
    expect(incompleteReasons(treatment, { quantity: 20, unit: 'l' })).toEqual([]);
    expect(incompleteReasons(kindOf('sowing'), { quantity: 7, unit: 'plants_ha' })).toEqual([
      PER_HECTARE_REASON,
    ]);
    // A harvest has no area: a yield per hectare is what it is.
    expect(incompleteReasons(kindOf('harvest'), { quantity: 90, unit: 'kg_ha' })).toEqual([]);
  });

  it('wants the volume or the duration of an irrigation', () => {
    const irrigation = kindOf('irrigation');
    expect(incompleteReasons(irrigation, { method: 'drip' })).toEqual([
      'Irrigazione senza volume né durata',
    ]);
    expect(incompleteReasons(irrigation, { method: 'drip', hours: 4 })).toEqual([]);
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

describe.runIf(Boolean(DATABASE_URL))('checks of the field book (Fase 4D) with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '' };
  const people = { admin: '' };
  const as = () => authHeaders(org.farm, people.admin, 'ADMIN');
  const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({ method, url, headers: as(), ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json<Json>() };
  };
  const plot = `Campo ${run}`;
  const entry = (kind: string, data: object, draft = false) =>
    call('POST', '/sector/field_book/records', {
      kind,
      ...(draft ? { draft: true } : {}),
      data: { date: '2026-06-10', plot, crop: 'Mais', ...data },
    });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda 4D ${run}`, module: 'agri' })).id;
    people.admin = (
      await users.createUser(org.farm, { email: `admin-${run}@pr4d.local`, role: 'ADMIN' })
    ).id;
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['field_book', 'land'] },
    });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3037',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-field-book-4d',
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

  it('does not save a date after today nor a minimum over the maximum', async () => {
    const tomorrow = new Date(Date.parse(`${todayInRome()}T12:00:00Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10);
    for (const draft of [false, true]) {
      const future = await entry('tillage', { date: tomorrow, operation: 'ploughing' }, draft);
      expect(future.status).toBe(400);
      expect(future.body.error?.message).toBe('La data non può essere dopo oggi');
    }
    expect((await entry('tillage', { date: todayInRome(), operation: 'ploughing' })).status).toBe(
      201,
    );
    const weather = await entry('observation', {
      observationType: 'weather_damage',
      tempMin: 12,
      tempMax: 4,
      weatherSource: 'observed',
    });
    expect(weather.status).toBe(400);
    expect(weather.body.error?.message).toBe('La temperatura minima è più alta della massima');
  });

  it('keeps a dose per hectare without area and a dry irrigation incomplete', async () => {
    const dose = await entry('fertilization', { product: 'Urea', quantity: 150, unit: 'kg_ha' });
    expect(dose.body.data.review).toMatchObject({
      state: 'INCOMPLETE',
      reasons: ['Prodotto non scelto dal catalogo', PER_HECTARE_REASON],
    });
    const water = await entry('irrigation', { method: 'drip' });
    expect(water.body.data.review).toMatchObject({
      state: 'INCOMPLETE',
      reasons: ['Irrigazione senza volume né durata'],
    });
  });

  it('shows late entries, copies, a harvest before the sowing and unusual units', async () => {
    const late = await entry('tillage', { date: '2026-03-01', operation: 'harrowing' });
    await prisma.sectorRecord.update({
      where: { id: String(late.body.data.id) },
      data: { createdAt: new Date('2026-04-15T10:00:00Z') },
    });
    const copy = { date: '2026-05-02', product: 'Rame', quantity: 3, unit: 'kg' };
    const first = await entry('treatment', copy);
    const second = await entry('treatment', { ...copy, product: ' rame ' });
    await entry('treatment', { ...copy, quantity: 4 });
    await entry('harvest', { date: '2026-05-20', quantity: 10, unit: 'q' });
    await entry('sowing', { date: '2026-06-01', method: 'sowing' });
    const heavy = await entry('treatment', {
      date: '2026-05-03',
      product: 'Zolfo',
      quantity: 2,
      unit: 'q',
    });

    const checks = (await call('GET', '/land/anomalies')).body.data;
    const of = (kind: string) => checks.filter((c) => c.kind === kind);
    // Written now, every entry of this test is late; the one moved back is 45 days late.
    expect(of('FIELD_BOOK_LATE_ENTRY').find((c) => c.recordId === late.body.data.id)).toEqual(
      expect.objectContaining({ date: '2026-03-01', recordedOn: '2026-04-15', days: 45 }),
    );
    expect(of('FIELD_BOOK_DUPLICATE')).toEqual([
      expect.objectContaining({ recordId: first.body.data.id, recordIds: [second.body.data.id] }),
    ]);
    expect(of('FIELD_BOOK_HARVEST_BEFORE_SOWING')).toEqual([
      expect.objectContaining({ sowingDate: '2026-06-01' }),
    ]);
    expect(of('FIELD_BOOK_UNIT_UNUSUAL')).toEqual([
      expect.objectContaining({ recordId: heavy.body.data.id, unit: 'quintali' }),
    ]);
  });
});
