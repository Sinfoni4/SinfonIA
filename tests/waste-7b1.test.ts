/**
 * Fase 7B-1 (AGR-09): waste and RENTRI for farms and artisans. The rules on waste live in the same
 * console as those of the CAP (another domain, other facts); the guided check of a site only
 * suggests a regime with its reasons and a person confirms it; an EER code is proposed and counts
 * only once confirmed; transporters and plants show what is missing or expiring.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import {
  changeRuleState,
  createRule,
  listRules,
  type RuleContentInput,
} from '../src/core/pac/pac-rules.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { eerHazardous, normalizeEer, wasteCatalogFor } from '../src/modules/waste-catalog.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type {
  ScreeningView,
  WasteOverview,
  WastePartnerView,
  WasteTypeView,
} from '../src/core/waste/waste.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY = 86_400_000;
const isoDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

describe('the EER codes and the typical waste', () => {
  it('writes a code the same way and reads the «*»', () => {
    expect(normalizeEer('150110*')).toBe('15 01 10*');
    expect(normalizeEer('15.01.02')).toBe('15 01 02');
    expect(normalizeEer('1501')).toBeNull();
    expect(eerHazardous('13 02 05*')).toBe(true);
    expect(eerHazardous('16 01 03')).toBe(false);
  });

  it('suggests the waste of the sector', () => {
    const agri = wasteCatalogFor('agri').map((e) => e.id);
    const artisan = wasteCatalogFor('artisan').map((e) => e.id);
    expect(agri).toContain('plant_protection_containers');
    expect(agri).not.toContain('paints_solvents');
    expect(artisan).toContain('paints_solvents');
    expect(artisan).toContain('waste_oil');
    expect(agri).toContain('waste_oil');
  });
});

describe.runIf(Boolean(DATABASE_URL))('waste and RENTRI (Fase 7B-1)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', shop: '', off: '', other: '' };
  const people = { farm: '', member: '', shop: '', off: '', author: '', checker: '' };
  const docs = { farm: '', other: '' };
  const rules = { registration: '', fir: '' };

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

  const source = [{ url: 'https://www.rentri.gov.it/', reference: 'D.M. 59/2023 (dato di prova)' }];
  const publish = async (code: string, content: RuleContentInput) => {
    const created = await createRule(
      prisma,
      { userId: people.author },
      { code, ...content },
      'WASTE',
    );
    await changeRuleState(prisma, { userId: people.author }, created.versionId, {
      to: 'IN_REVIEW',
    });
    await changeRuleState(prisma, { userId: people.checker }, created.versionId, {
      to: 'PUBLISHED',
    });
    return created.versionId;
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    const tenant = async (name: string, module: string, features: string[]) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}`, module })).id;
      await prisma.tenant.update({ where: { id }, data: { enabledFeatures: features } });
      return id;
    };
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER' = 'ADMIN') =>
      (await users.createUser(orgId, { email: `${name}-${run}@waste7b1.local`, role })).id;
    org.farm = await tenant('Azienda rifiuti', 'agri', ['waste_records']);
    org.shop = await tenant('Officina rifiuti', 'artisan', ['waste_records']);
    org.off = await tenant('Azienda senza rifiuti', 'agri', []);
    org.other = await tenant('Altra azienda rifiuti', 'agri', ['waste_records']);
    people.farm = await user(org.farm, 'farm');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.shop = await user(org.shop, 'shop');
    people.off = await user(org.off, 'off');
    people.author = await user(org.other, 'platform-author');
    people.checker = await user(org.other, 'platform-checker');
    const document = async (orgId: string, title: string) =>
      (
        await prisma.companyDocument.create({
          data: { orgId, title, category: 'environment', source: 'dashboard' },
        })
      ).id;
    docs.farm = await document(org.farm, 'Analisi del rifiuto (dato di prova)');
    docs.other = await document(org.other, 'Documento di un’altra azienda (dato di prova)');

    // The test database may keep rules on waste of earlier runs: they are retired first, so the
    // check of the sites reads only the rules of this run.
    const old = await prisma.pacRuleVersion.findMany({
      where: { state: 'PUBLISHED', rule: { domain: 'WASTE' } },
      select: { id: true },
    });
    for (const v of old) {
      await changeRuleState(prisma, { userId: people.checker }, v.id, {
        to: 'RETIRED',
        reason: 'Regola di una prova precedente',
      });
    }

    rules.registration = await publish(`RENTRI-ISCR-${run}`, {
      title: 'Iscrizione dei produttori di rifiuti pericolosi (dato di prova)',
      scope: 'WASTE_REGISTRATION',
      sources: source,
      conditions: { fact: 'waste.hazardous', op: 'is', value: true },
      exceptions: [
        {
          label: 'Imprenditore agricolo',
          when: { fact: 'profile.form', op: 'eq', value: 'AGRI_ENTREPRENEUR' },
        },
      ],
      certainty: 'CONFIRMED',
    });
    rules.fir = await publish(`RENTRI-FIR-${run}`, {
      title: 'Formulario per i rifiuti pericolosi (dato di prova)',
      scope: 'WASTE_FIR',
      sources: source,
      conditions: { fact: 'waste.hazardous', op: 'is', value: true },
      certainty: 'CONFIRMED',
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3036',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-waste-7b1',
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
    // The rules of this run are retired: other runs start clean.
    for (const id of Object.values(rules).filter(Boolean)) {
      await changeRuleState(prisma, { userId: people.checker }, id, {
        to: 'RETIRED',
        reason: 'Fine della prova',
      }).catch(() => undefined);
    }
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('keeps the rules on waste apart from those of the CAP, with their own facts', async () => {
    const author = { userId: people.author };
    const fail = (content: RuleContentInput & { code: string }) =>
      createRule(prisma, author, content, 'WASTE').then(
        () => null,
        (e: Error) => e.message,
      );
    expect(
      await fail({
        code: `W-PAC-${run}`,
        title: 'Con un dato della PAC',
        conditions: { fact: 'campaign.area', op: 'gt', value: 1 },
      }),
    ).toMatch(/Dato sconosciuto/);
    expect(await fail({ code: `W-Y-${run}`, title: 'Con gli anni', fromYear: 2026 })).toMatch(
      /anni di campagna/,
    );
    expect(await fail({ code: `W-S-${run}`, title: 'Ambito PAC', scope: 'ECOSCHEME' })).toMatch(
      /Ambito non ammesso/,
    );
    // A rule of the CAP cannot be about waste either.
    await expect(
      createRule(prisma, author, { code: `P-W-${run}`, title: 'PAC', scope: 'WASTE_FIR' }),
    ).rejects.toThrow(/Ambito non ammesso/);

    const waste = await listRules(prisma, 'WASTE');
    const pac = await listRules(prisma, 'PAC');
    expect(waste.map((r) => r.code)).toContain(`RENTRI-ISCR-${run}`);
    expect(pac.map((r) => r.code)).not.toContain(`RENTRI-ISCR-${run}`);
    expect(waste.find((r) => r.code === `RENTRI-FIR-${run}`)?.published).not.toBeNull();
  });

  it('is only for the companies with the function on, in a sector it fits', async () => {
    const off = await call('GET', '/waste', org.off, people.off);
    expect(off.status).toBe(403);
    expect(off.body.error?.code).toBe('WASTE_FEATURE_OFF');
    const farm = await call('GET', '/waste', org.farm, people.farm);
    expect(farm.status).toBe(200);
    const view = data<WasteOverview>(farm);
    expect(view.module).toBe('agri');
    expect(view.catalog.map((c) => c.id)).toContain('plant_protection_containers');
    expect(view.questions.map((q) => q.id)).toContain('profile.form');
    expect(view.rules).toBe(2);
  });

  it('screens a farm: a suggestion with reasons, then a person confirms the regime', async () => {
    const site = await call('POST', '/waste/sites', org.farm, people.farm, {
      name: 'Centro aziendale',
      municipality: 'Udine',
      province: 'ud',
      region: 'friuli_venezia_giulia',
      employees: 3,
      storageCriterion: 'TIME',
    });
    expect(site.status).toBe(201);
    const siteId = data<{ id: string }>(site).id;
    expect(
      (await call('POST', '/waste/sites', org.farm, people.farm, { name: 'X', province: 'Udine' }))
        .status,
    ).toBe(400);

    // Nothing answered: the rules say «da verificare» and why.
    const first = await call('POST', `/waste/sites/${siteId}/screenings`, org.farm, people.farm);
    expect(first.status).toBe(201);
    const unknown = data<ScreeningView>(first);
    expect(unknown.suggested).toBe('TO_VERIFY');
    expect(unknown.suggestedReason).toMatch(/Produce rifiuti pericolosi/);
    expect(unknown.results.map((r) => r.code).sort()).toEqual(
      [`RENTRI-FIR-${run}`, `RENTRI-ISCR-${run}`].sort(),
    );

    // A waste from the typical list: the code is only proposed.
    const added = await call('POST', '/waste/types', org.farm, people.farm, {
      catalogId: 'plant_protection_containers',
      siteId,
    });
    expect(added.status).toBe(201);
    const typeId = data<{ id: string }>(added).id;
    let types = data<WasteTypeView[]>(await call('GET', '/waste/types', org.farm, people.farm));
    let type = types.find((t) => t.id === typeId)!;
    expect(type.proposedEer).toBe('15 01 10*');
    expect(type.eerCode).toBeNull();
    expect(type.physicalState).toBe('SOLID');
    expect(type.warnings.join(' ')).toMatch(/va confermato/);
    expect(type.catalogNote).toMatch(/triplo risciacquo/);

    // A proposed code does not count: the check is still «da verificare».
    const still = data<ScreeningView>(
      await call('POST', `/waste/sites/${siteId}/screenings`, org.farm, people.farm),
    );
    expect(still.suggested).toBe('TO_VERIFY');

    // Confirming needs a reason; a code without «*» has no hazard classes.
    expect(
      (
        await call('POST', `/waste/types/${typeId}/confirm`, org.farm, people.farm, {
          eerCode: '150110*',
          note: '',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', `/waste/types/${typeId}/confirm`, org.farm, people.farm, {
          eerCode: '150102',
          hazardClasses: ['HP14'],
          note: 'Scheda di sicurezza',
        })
      ).body.error?.message,
    ).toMatch(/non pericoloso/);
    expect(
      (
        await call('POST', `/waste/types/${typeId}/confirm`, org.farm, people.farm, {
          eerCode: '150110*',
          hazardClasses: ['hp14'],
          note: 'Contenitori non bonificati: scheda di sicurezza del prodotto',
          analysisDocumentId: docs.other,
        })
      ).body.error?.message,
    ).toMatch(/Documento non trovato/);
    const confirmed = await call('POST', `/waste/types/${typeId}/confirm`, org.farm, people.farm, {
      eerCode: '150110*',
      hazardClasses: ['hp14'],
      note: 'Contenitori non bonificati: scheda di sicurezza del prodotto',
      analysisDocumentId: docs.farm,
    });
    expect(confirmed.status).toBe(200);
    expect(data<{ hazardous: boolean }>(confirmed).hazardous).toBe(true);

    // The company says it is a farmer (art. 2135): no registration, but the FIR stays.
    const profile = await call('PUT', '/waste/profile', org.farm, people.farm, {
      answers: { 'profile.form': 'AGRI_ENTREPRENEUR', 'waste.hazardous': false },
    });
    expect(profile.status).toBe(200);
    expect(
      (
        await call('PUT', '/waste/profile', org.farm, people.farm, {
          answers: { 'campaign.area': 3 },
        })
      ).status,
    ).toBe(400);
    const farmer = data<ScreeningView>(
      await call('POST', `/waste/sites/${siteId}/screenings`, org.farm, people.farm),
    );
    // The confirmed hazardous code says more than the answer «no».
    expect(farmer.facts['waste.hazardous']).toBe(true);
    expect(farmer.facts['types.codes']).toEqual(['15 01 10*']);
    expect(farmer.facts['company.region']).toBe('friuli_venezia_giulia');
    expect(farmer.suggested).toBe('NOT_REGISTERED');
    const registration = farmer.results.find((r) => r.code === `RENTRI-ISCR-${run}`)!;
    expect(registration.outcome).toBe('NOT_APPLICABLE');
    expect(registration.reasons.map((r) => r.text).join(' ')).toMatch(/Imprenditore agricolo/);

    // Only the latest check is confirmed, with a note, once.
    expect(
      (
        await call('POST', `/waste/screenings/${still.id}/confirm`, org.farm, people.farm, {
          regime: 'NOT_REGISTERED',
          note: 'Verificato con l’associazione',
        })
      ).body.error?.code,
    ).toBe('WASTE_SCREENING_OLD');
    expect(
      (
        await call('POST', `/waste/screenings/${farmer.id}/confirm`, org.farm, people.farm, {
          regime: 'NOT_REGISTERED',
          note: 'x',
        })
      ).status,
    ).toBe(400);
    const ok = await call('POST', `/waste/screenings/${farmer.id}/confirm`, org.farm, people.farm, {
      regime: 'NOT_REGISTERED',
      note: 'Verificato con l’associazione di categoria',
      documentId: docs.farm,
    });
    expect(ok.status).toBe(200);
    expect(
      (
        await call('POST', `/waste/screenings/${farmer.id}/confirm`, org.farm, people.farm, {
          regime: 'EXCLUDED',
          note: 'Ripensamento',
        })
      ).body.error?.code,
    ).toBe('WASTE_CONFIRMED');
    const view = data<WasteOverview>(await call('GET', '/waste', org.farm, people.farm));
    const shown = view.sites.find((s) => s.id === siteId)!;
    expect(shown.regime).toBe('NOT_REGISTERED');
    expect(shown.lastScreening?.confirmedBy).toBe(`farm-${run}@waste7b1.local`);
    expect(shown.lastScreening?.confirmDocument?.id).toBe(docs.farm);

    // The database keeps the check as it was.
    await expect(
      prisma.wasteScreening.update({ where: { id: farmer.id }, data: { suggested: 'EXCLUDED' } }),
    ).rejects.toThrow();
    const logged = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'WASTE_REGIME_CONFIRMED' },
    });
    expect(logged?.payload).toMatchObject({
      suggested: 'NOT_REGISTERED',
      confirmed: 'NOT_REGISTERED',
    });

    // Changing what the waste is takes the confirmation away.
    const changed = await call('PUT', `/waste/types/${typeId}`, org.farm, people.farm, {
      siteId,
      description: 'Contenitori di fitofarmaci bonificati',
      physicalState: 'SOLID',
      proposedEer: '150102',
    });
    expect(data<{ confirmationRemoved: boolean }>(changed).confirmationRemoved).toBe(true);
    types = data<WasteTypeView[]>(await call('GET', '/waste/types', org.farm, people.farm));
    type = types.find((t) => t.id === typeId)!;
    expect(type.eerCode).toBeNull();
    expect(type.proposedEer).toBe('15 01 02');
  });

  it('screens an artisan with hazardous waste as probably bound to register', async () => {
    const site = data<{ id: string }>(
      await call('POST', '/waste/sites', org.shop, people.shop, { name: 'Officina' }),
    );
    await call('PUT', '/waste/profile', org.shop, people.shop, {
      answers: { 'profile.form': 'ARTISAN', 'profile.trade': 'MECHANIC', 'waste.hazardous': true },
      rentriNumber: 'OP-PROVA-1',
      rentriRegisteredOn: isoDay(-30),
      annualFee: '15,00',
    });
    const s = data<ScreeningView>(
      await call('POST', `/waste/sites/${site.id}/screenings`, org.shop, people.shop),
    );
    expect(s.suggested).toBe('RENTRI_REGISTERED');
    expect(s.suggestedReason).toMatch(/Probabilmente obbligata/);
    const view = data<WasteOverview>(await call('GET', '/waste', org.shop, people.shop));
    expect(view.profile.rentriNumber).toBe('OP-PROVA-1');
    expect(view.profile.annualFee).toBe('15.00');
    expect(view.catalog.map((c) => c.id)).toContain('paints_solvents');
    // A typical waste of another sector is not offered.
    expect(
      (
        await call('POST', '/waste/types', org.shop, people.shop, {
          catalogId: 'plant_protection_containers',
        })
      ).status,
    ).toBe(400);
  });

  it('shows what is missing or expiring for transporters and plants', async () => {
    const transporter = await call('POST', '/waste/partners', org.farm, people.farm, {
      kind: 'TRANSPORTER',
      name: 'Trasporti Prova (dato di prova)',
    });
    expect(transporter.status).toBe(201);
    await call('POST', '/waste/partners', org.farm, people.farm, {
      kind: 'PLANT',
      name: 'Impianto Prova (dato di prova)',
      authorizationNumber: 'AUA 12/2020',
      authorizationExpiresOn: isoDay(-1),
      operations: ['r13', 'D15'],
      acceptedEer: ['150110*', '15 01 02'],
    });
    await call('POST', '/waste/partners', org.farm, people.farm, {
      kind: 'CIRCUIT',
      name: 'Circuito Prova (dato di prova)',
      agreementNumber: 'CONV-1',
      agreementExpiresOn: isoDay(20),
    });
    const bad = await call('POST', '/waste/partners', org.farm, people.farm, {
      kind: 'PLANT',
      name: 'Impianto sbagliato',
      operations: ['X9'],
    });
    expect(bad.status).toBe(400);
    expect(
      (
        await call('POST', '/waste/partners', org.farm, people.farm, {
          kind: 'PLANT',
          name: 'Impianto sbagliato',
          acceptedEer: ['1501'],
        })
      ).body.error?.message,
    ).toMatch(/Codice EER non valido/);
    const list = data<WastePartnerView[]>(
      await call('GET', '/waste/partners', org.farm, people.farm),
    );
    const named = (prefix: string) => list.find((p) => p.name.startsWith(prefix))!;
    expect(named('Trasporti').warnings.join(' ')).toMatch(/Albo gestori/);
    expect(named('Impianto Prova').warnings.join(' ')).toMatch(/Autorizzazione scaduta/);
    expect(named('Impianto Prova').operations).toEqual(['R13', 'D15']);
    expect(named('Impianto Prova').acceptedEer).toEqual(['15 01 10*', '15 01 02']);
    expect(named('Circuito').warnings.join(' ')).toMatch(/Convenzione in scadenza/);
    const view = data<WasteOverview>(await call('GET', '/waste', org.farm, people.farm));
    expect(view.counts.partners).toBe(3);
    expect(view.counts.partnerWarnings).toBe(3);
  });

  it('lets a member read but not write, and keeps every company to its own data', async () => {
    expect((await call('GET', '/waste', org.farm, people.member, undefined, 'MEMBER')).status).toBe(
      200,
    );
    expect(
      (await call('POST', '/waste/sites', org.farm, people.member, { name: 'Magazzino' }, 'MEMBER'))
        .status,
    ).toBe(403);
    const farmSites = data<WasteOverview>(await call('GET', '/waste', org.farm, people.farm)).sites;
    const shopSite = await call(
      'POST',
      `/waste/sites/${farmSites[0].id}/screenings`,
      org.shop,
      people.shop,
    );
    expect(shopSite.status).toBe(404);
  });
});
