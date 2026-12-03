/**
 * Fase 4C (QD-04, QD-05, QD-06, QD-08): the new kinds of entry of the field book: sowings, field
 * operations, irrigations and observations, with the type of fertilizer and the lot of a harvest.
 * Water without «misurato» or «stimato», and weather without its source, keep an entry
 * «incompleta»; the new kinds name a plot like the others.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { incompleteReasons } from '../src/core/sector/register-review.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { AGRI_CATALOG } from '../src/modules/agri-catalog.js';
import { FIELD_BOOK_RECORDS } from '../src/modules/sector-records.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const kindOf = (kind: string) => FIELD_BOOK_RECORDS.find((k) => k.kind === kind)!;

describe('new kinds of the field book (Fase 4C)', () => {
  it('declares the new registers, all reviewed and linked to a plot', () => {
    expect(FIELD_BOOK_RECORDS.map((k) => k.kind)).toEqual([
      'treatment',
      'fertilization',
      'harvest',
      'sowing',
      'tillage',
      'irrigation',
      'observation',
    ]);
    expect(FIELD_BOOK_RECORDS.every((k) => k.review && k.plotLink)).toBe(true);
    expect(kindOf('tillage').fields.find((f) => f.key === 'crop')?.required).toBe(false);
    expect(AGRI_CATALOG.modules.find((m) => m.code === 'AGR-02')?.description).toContain(
      'Quaderno di campagna',
    );
  });

  it('keeps water and weather incomplete without where they come from', () => {
    const irrigation = kindOf('irrigation');
    expect(incompleteReasons(irrigation, { volume: 120 })).toEqual([
      'Volume d’acqua senza «misurato» o «stimato»',
    ]);
    expect(incompleteReasons(irrigation, { volume: 120, volumeSource: 'estimated' })).toEqual([]);
    const observation = kindOf('observation');
    // One reason for the weather, however many values are written.
    expect(incompleteReasons(observation, { rain: 12, tempMin: 3 })).toEqual([
      'Dati meteo senza la fonte (osservati o stimati)',
    ]);
    expect(incompleteReasons(observation, { rain: 12, weatherSource: 'observed' })).toEqual([]);
    expect(incompleteReasons(kindOf('sowing'), { quantity: 30 })).toEqual([
      'Quantità senza unità di misura',
    ]);
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};
type Review = { state: string; reasons: string[] };

describe.runIf(Boolean(DATABASE_URL))(
  'new registers of the field book (Fase 4C) with PostgreSQL',
  () => {
    const run = randomUUID().slice(0, 8);
    let prisma: PrismaClient;
    let app: ReturnType<typeof buildServer>;
    const org = { farm: '' };
    const people = { admin: '' };
    const as = (who: keyof typeof people) => authHeaders(org.farm, people[who], 'ADMIN');
    const call = async (
      method: 'GET' | 'POST' | 'PATCH',
      url: string,
      headers: Record<string, string>,
      payload?: object,
    ) => {
      const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
      const json = res.headers['content-type']?.toString().startsWith('application/json');
      return {
        status: res.statusCode,
        body: (json ? res.json<Json>() : {}) as Json,
      };
    };
    const book = '/sector/field_book';
    const reviewOf = (body: Json) => body.data.review as Review;

    beforeAll(async () => {
      prisma = createPrismaClient(DATABASE_URL!);
      await prisma.$connect();
      const tenants = new TenantRepository(prisma);
      const users = new UserRepository(prisma);
      org.farm = (await tenants.createTenant({ name: `Azienda 4C ${run}`, module: 'agri' })).id;
      people.admin = (
        await users.createUser(org.farm, { email: `admin-${run}@pr4c.local`, role: 'ADMIN' })
      ).id;
      await prisma.tenant.update({
        where: { id: org.farm },
        data: { enabledFeatures: ['field_book', 'land'] },
      });
      const cfg = loadConfig({
        NODE_ENV: 'test',
        PORT: '3036',
        DATABASE_URL: DATABASE_URL!,
        SERVICE_NAME: 'sinfonia-field-book-4c',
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

    it('writes the new kinds and puts them in review or incomplete', async () => {
      const entry = (kind: string, data: object) =>
        call('POST', `${book}/records`, as('admin'), {
          kind,
          data: { date: '2026-04-10', plot: `Campo ${run}`, ...data },
        });
      const sowing = await entry('sowing', {
        crop: 'Mais',
        variety: 'Pioneer',
        method: 'sowing',
        quantity: 25,
        unit: 'kg_ha',
        area: 2,
        seedLot: 'L-2026-01',
      });
      expect(sowing.status).toBe(201);
      expect(sowing.body.data.title).toBe(`Mais · Campo ${run}`);
      expect(reviewOf(sowing.body).state).toBe('IN_REVIEW');

      // A field operation without a crop; its type is required.
      const tillage = await entry('tillage', { operation: 'ploughing', hours: 3.5 });
      expect(tillage.status).toBe(201);
      expect(tillage.body.data.title).toBe(`Aratura · Campo ${run}`);
      expect((await entry('tillage', { hours: 2 })).status).toBe(400);

      const water = await entry('irrigation', { crop: 'Mais', method: 'drip', volume: 140 });
      expect(reviewOf(water.body)).toMatchObject({
        state: 'INCOMPLETE',
        reasons: ['Volume d’acqua senza «misurato» o «stimato»'],
      });
      const fixed = await call(
        'PATCH',
        `${book}/records/${String(water.body.data.id)}`,
        as('admin'),
        {
          data: {
            date: '2026-04-10',
            plot: `Campo ${run}`,
            crop: 'Mais',
            method: 'drip',
            volume: 140,
            volumeSource: 'measured',
            waterSource: 'well',
          },
          reason: 'Volume letto al contatore',
        },
      );
      expect(reviewOf(fixed.body).state).toBe('IN_REVIEW');

      const seen = await entry('observation', {
        crop: 'Mais',
        observationType: 'pest',
        subject: 'Piralide sulle piante di bordo',
        severity: 'medium',
        rain: 8,
      });
      expect(reviewOf(seen.body).reasons).toEqual([
        'Dati meteo senza la fonte (osservati o stimati)',
      ]);

      const fertilizer = await entry('fertilization', {
        crop: 'Mais',
        product: 'Letame maturo',
        fertilizerType: 'manure',
        composition: 'N 0,5%',
        quantity: 30,
        unit: 't',
      });
      expect(fertilizer.body.data.data).toMatchObject({ fertilizerType: 'manure' });
      const harvest = await entry('harvest', { crop: 'Mais', quantity: 80, unit: 'q', lot: 'R-1' });
      expect(harvest.body.data.data).toMatchObject({ lot: 'R-1' });
    });

    it('exports the new fields and proposes the plot of the new entries', async () => {
      const file = await app.inject({
        method: 'GET',
        url: `${book}/records/export?format=csv`,
        headers: as('admin'),
      });
      const header = file.body.split('\r\n')[0];
      for (const column of [
        'Varietà',
        'Tipo di lavorazione',
        'Volume (m³)',
        'Volume misurato o stimato',
        'Fonte del meteo',
        'Tipologia',
        'Lotto del prodotto',
      ]) {
        expect(header).toContain(column);
      }
      expect(file.body).toContain('Effluente zootecnico o digestato');

      await prisma.fieldPlot.create({ data: { orgId: org.farm, name: `campo ${run}` } });
      const matches = await call('GET', '/land/field-book/matches', as('admin'));
      const kinds = new Set(matches.body.data.map((m) => m.kind));
      for (const kind of ['sowing', 'tillage', 'irrigation', 'observation']) {
        expect(kinds.has(kind)).toBe(true);
      }
      expect(matches.body.data.every((m) => m.proposed !== null)).toBe(true);
    });
  },
);
