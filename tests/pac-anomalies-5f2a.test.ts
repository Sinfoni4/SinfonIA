/**
 * Fase 5F-2A (PAC-08): anomaly cases of a CAP campaign, with the acceptance tests of the AMS
 * signals: a photo without EXIF, coordinates far from the plots of the case, a signal past its
 * deadline, several documents, and no closing without an outcome. The company and its delegate
 * with UPDATE work a case; only the company closes it. The deadline is written with its source and
 * is confirmed only by an official document; a position is shown only after it is confirmed as
 * evidence, and only to who sees the document.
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
import { italianToday } from '../src/core/practice/request-reminders.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ImageMeta } from '../src/shared/exif.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY_MS = 86_400_000;

type Evidence = {
  id: string;
  document: { id: string; title: string | null };
  quality: string;
  qualityNote: string | null;
  fromAnswer: boolean;
  photo: { flags: string[]; hasPosition: boolean } | null;
  position: { lat: number; lon: number; accuracy: number | null; version: number } | null;
  positionToConfirm: boolean;
};
type Case = {
  id: string;
  kind: string;
  state: string;
  plots: Array<{ name: string }>;
  parcels: Array<{ label: string }>;
  assignee: { label: string } | null;
  due: {
    date: string;
    source: string | null;
    certainty: string;
    document: { title: string | null } | null;
  } | null;
  overdue: boolean;
  outcome: string | null;
  byDelegation: boolean;
  openedBy: string | null;
  evidence: Evidence[];
  requests: Array<{ id: string; state: string }>;
  history: Array<{ kind: string; byDelegation: boolean; by: string | null }>;
};
type Cases = { cases: Case[]; people: Array<{ id: string }>; can: { close: boolean } };

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const meta = (gps: ImageMeta['gps'], extra: Partial<ImageMeta> = {}): ImageMeta => ({
  hasExif: true,
  takenAt: '2020-06-01T10:00:00',
  takenOffset: '+02:00',
  gps,
  make: 'Samsung',
  model: 'SM-A546B',
  software: null,
  ...extra,
});

describe.runIf(Boolean(DATABASE_URL))('anomaly cases of CAP campaigns (Fase 5F-2A)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const YEAR = 2094;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { admin: '', operator: '', member: '', delegate: '' };
  const docs = { near: '', far: '', bare: '', report: '', official: '', admins: '', outcome: '' };
  const land = { vigna: '', prato: '', parcel: '' };
  let grantId = '';
  let campaign = '';
  const today = italianToday(new Date());
  const yesterday = isoDay(new Date(today.getTime() - DAY_MS));
  const nextMonth = isoDay(new Date(today.getTime() + 30 * DAY_MS));

  const as = (who: keyof typeof people) => {
    const of = {
      admin: [org.farm, 'ADMIN'],
      operator: [org.farm, 'OPERATOR'],
      member: [org.farm, 'MEMBER'],
      delegate: [org.caa, 'OPERATOR'],
    } as const;
    const [o, role] = of[who];
    return authHeaders(o, people[who], role);
  };
  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const own = (path: string) => `/pac${path}`;
  const viaGrant = (path: string) => `/grants/${grantId}/pac${path}`;
  const cases = async (who: 'admin' | 'delegate' | 'member' = 'admin') => {
    const url = who === 'delegate' ? viaGrant : own;
    const res = await call('GET', url(`/campaigns/${campaign}/anomalies`), as(who));
    expect(res.statusCode).toBe(200);
    return res.json<{ data: Cases }>().data;
  };
  const caseOf = async (id: string, who: 'admin' | 'delegate' = 'admin') =>
    (await cases(who)).cases.find((c) => c.id === id)!;
  const deadlineOf = (caseId: string) =>
    prisma.complianceDeadline.findUnique({ where: { pacCaseId: caseId } });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: `Azienda anomalie ${run}`, module: 'agri' })).id;
    org.caa = (await tenants.createTenant({ name: `CAA anomalie ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['land', 'pac_campaign'] },
    });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pac5f2.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.delegate = await user(org.caa, 'delegate', 'OPERATOR');

    // Two plots near Cormons, one with a reference point, and a parcel.
    land.vigna = (
      await prisma.fieldPlot.create({
        data: { orgId: org.farm, name: `Vigna ${run}`, refLat: 45.95, refLon: 13.47 },
      })
    ).id;
    land.prato = (
      await prisma.fieldPlot.create({ data: { orgId: org.farm, name: `Prato ${run}` } })
    ).id;
    land.parcel = (
      await prisma.landParcel.create({
        data: { orgId: org.farm, municipality: 'Cormons', sheet: '12', number: '345' },
      })
    ).id;

    const document = async (
      title: string,
      visibility: 'ORGANIZATION' | 'ADMINS',
      image?: ImageMeta,
    ) => {
      const d = await prisma.companyDocument.create({
        data: { orgId: org.farm, title, category: 'other', source: 'dashboard', visibility },
      });
      await prisma.companyDocumentVersion.create({
        data: {
          orgId: org.farm,
          documentId: d.id,
          version: 1,
          fileName: image ? `${title}.jpg` : `${title}.pdf`,
          mimeType: image ? 'image/jpeg' : 'application/pdf',
          fileSize: 10,
          storagePath: `${org.farm}/${d.id}`,
          contentHash: randomUUID(),
          ocrStatus: 'COMPLETED',
          ...(image ? { imageMeta: image } : {}),
        },
      });
      return d.id;
    };
    docs.near = await document(
      `Foto vicina ${run}`,
      'ORGANIZATION',
      meta({
        lat: 45.9502,
        lon: 13.4703,
        altitude: 60,
        accuracy: 4,
      }),
    );
    docs.far = await document(
      `Foto lontana ${run}`,
      'ORGANIZATION',
      meta({
        lat: 46.05,
        lon: 13.6,
        altitude: null,
        accuracy: 12,
      }),
    );
    docs.bare = await document(`Foto da chat ${run}`, 'ORGANIZATION', {
      hasExif: false,
      takenAt: null,
      takenOffset: null,
      gps: null,
      make: null,
      model: null,
      software: null,
    });
    docs.report = await document(`Relazione agronomo ${run}`, 'ORGANIZATION');
    docs.official = await document(`Comunicazione AGEA ${run}`, 'ORGANIZATION');
    docs.admins = await document(
      `Foto riservata ${run}`,
      'ADMINS',
      meta({
        lat: 45.95,
        lon: 13.47,
        altitude: null,
        accuracy: null,
      }),
    );
    docs.outcome = await document(`Esito AGEA ${run}`, 'ORGANIZATION');

    const grant = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types: ['practices', 'pac', 'documents'] },
        operations: ['READ', 'UPDATE'],
        validUntil: new Date(Date.now() + 60 * DAY_MS),
      },
    });
    grantId = grant.id;
    await prisma.accessGrantBeneficiary.create({
      data: { grantId, userId: people.delegate, status: 'ACTIVE' },
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3031',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-pac-5f2a',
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
    campaign = (await call('POST', '/pac/campaigns', as('admin'), { year: YEAR })).json<{
      data: { id: string };
    }>().data.id;
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  const signal = {
    kind: 'AMS_SIGNAL',
    source: 'app AGEA (dato dimostrativo)',
    description: 'Coltura dichiarata diversa da quella rilevata (dato dimostrativo)',
  };

  it('opens a case with its plots, parcels, person and a deadline «da verificare»', async () => {
    const missing = await call('POST', own(`/campaigns/${campaign}/anomalies`), as('admin'), {
      ...signal,
      receivedOn: isoDay(today),
      dueDate: nextMonth,
    });
    expect(missing.statusCode).toBe(400);
    const future = await call('POST', own(`/campaigns/${campaign}/anomalies`), as('admin'), {
      ...signal,
      receivedOn: nextMonth,
    });
    expect(future.statusCode).toBe(400);
    expect(
      (
        await call('POST', own(`/campaigns/${campaign}/anomalies`), as('member'), {
          ...signal,
          receivedOn: isoDay(today),
        })
      ).statusCode,
    ).toBe(403);

    const res = await call('POST', own(`/campaigns/${campaign}/anomalies`), as('admin'), {
      ...signal,
      receivedOn: isoDay(today),
      severity: 'HIGH',
      plotIds: [land.vigna],
      parcelIds: [land.parcel],
      assigneeId: people.operator,
      dueDate: nextMonth,
      dueSource: 'messaggio nell’app AGEA',
    });
    expect(res.statusCode).toBe(201);
    const id = res.json<{ data: { id: string } }>().data.id;
    const view = await caseOf(id);
    expect(view).toMatchObject({
      state: 'OPEN',
      plots: [{ name: `Vigna ${run}` }],
      parcels: [{ label: expect.stringContaining('Cormons') as string }],
      assignee: { label: expect.stringContaining('operator') as string },
      due: { date: nextMonth, certainty: 'TO_VERIFY', document: null },
      overdue: false,
    });
    const deadline = await deadlineOf(id);
    expect(deadline).toMatchObject({
      category: 'PAC',
      certainty: 'TO_VERIFY',
      status: 'OPEN',
      userId: people.operator,
    });
    expect(deadline?.title).toContain('Segnalazione AMS');

    // The official document confirms the deadline; removing it makes it «da verificare» again.
    const confirm = await call('PATCH', own(`/anomaly-cases/${id}`), as('admin'), {
      dueDate: nextMonth,
      dueSource: 'messaggio nell’app AGEA',
      dueDocumentId: docs.official,
    });
    expect(confirm.statusCode).toBe(200);
    expect((await caseOf(id)).due).toMatchObject({
      certainty: 'CONFIRMED',
      document: { title: `Comunicazione AGEA ${run}` },
    });
    expect((await deadlineOf(id))?.certainty).toBe('CONFIRMED');
    await call('PATCH', own(`/anomaly-cases/${id}`), as('admin'), {
      dueDate: nextMonth,
      dueSource: 'messaggio nell’app AGEA',
      dueDocumentId: null,
    });
    expect((await deadlineOf(id))?.certainty).toBe('TO_VERIFY');

    // The text never enters the activity log.
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'PAC_CASE_OPENED' },
    });
    expect(JSON.stringify(audit?.payload)).not.toContain('dichiarata');
  });

  it('lets the delegate open a case, never choosing a person, and tells it on the campaign', async () => {
    const chosen = await call(
      'POST',
      viaGrant(`/campaigns/${campaign}/anomalies`),
      as('delegate'),
      {
        ...signal,
        kind: 'CHECK',
        receivedOn: isoDay(today),
        assigneeId: people.operator,
      },
    );
    expect(chosen.statusCode).toBe(400);
    // A signal past its deadline (the deadline a person read, already passed).
    const res = await call('POST', viaGrant(`/campaigns/${campaign}/anomalies`), as('delegate'), {
      ...signal,
      kind: 'CHECK',
      receivedOn: isoDay(today),
      plotIds: [land.vigna, land.prato],
      dueDate: yesterday,
      dueSource: 'verbale (dato dimostrativo)',
    });
    expect(res.statusCode).toBe(201);
    const id = res.json<{ data: { id: string } }>().data.id;
    const mine = await caseOf(id, 'delegate');
    expect(mine).toMatchObject({ byDelegation: true, overdue: true, assignee: null });
    expect((await cases('delegate')).people).toEqual([]);
    expect((await caseOf(id)).openedBy).toBe(`CAA anomalie ${run}`);

    const view = (await call('GET', own(`/campaigns/${campaign}`), as('admin'))).json<{
      data: { checks: Array<{ code: string; count?: number; overdue?: number }> };
    }>().data;
    expect(view.checks).toContainEqual({ code: 'ANOMALY_OPEN', count: 2, overdue: 1 });
  });

  it('assesses several documents and shows a position only once confirmed', async () => {
    const id = (await cases()).cases.find((c) => !c.byDelegation)!.id;
    const add = await call('POST', own(`/anomaly-cases/${id}/evidence`), as('admin'), {
      documentIds: [docs.near, docs.far, docs.bare, docs.report, docs.admins],
    });
    expect(add.statusCode).toBe(201);
    expect(add.json<{ data: { added: number } }>().data.added).toBe(5);
    // Given again: left as it is.
    const again = await call('POST', own(`/anomaly-cases/${id}/evidence`), as('admin'), {
      documentIds: [docs.near],
    });
    expect(again.json<{ data: { added: number } }>().data.added).toBe(0);

    let view = await caseOf(id);
    const byTitle = (v: Case, title: string) =>
      v.evidence.find((e) => e.document.title?.startsWith(title))!;
    expect(byTitle(view, 'Foto vicina').photo?.flags).toEqual([]);
    // Coordinates far from the plots of the case.
    expect(byTitle(view, 'Foto lontana').photo?.flags).toEqual(['FAR_FROM_PLOT']);
    // A photo without EXIF.
    expect(byTitle(view, 'Foto da chat').photo?.flags).toEqual(['NO_METADATA']);
    expect(byTitle(view, 'Relazione').photo).toBeNull();
    for (const e of view.evidence) {
      expect(e.position).toBeNull();
      expect(e.quality).toBe('TO_ASSESS');
    }
    expect(byTitle(view, 'Foto vicina').positionToConfirm).toBe(true);
    expect(byTitle(view, 'Foto da chat').positionToConfirm).toBe(false);

    // «Non sufficiente» needs a note.
    const bare = byTitle(view, 'Foto da chat');
    expect(
      (
        await call('POST', viaGrant(`/anomaly-evidence/${bare.id}/assess`), as('delegate'), {
          quality: 'INSUFFICIENT',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call('POST', viaGrant(`/anomaly-evidence/${bare.id}/assess`), as('delegate'), {
          quality: 'INSUFFICIENT',
          note: 'senza data né posizione: rifare la foto inviandola come file',
        })
      ).statusCode,
    ).toBe(200);

    // A photo without a position cannot be confirmed; the near one can, by the delegate too.
    expect(
      (
        await call('POST', own(`/anomaly-evidence/${bare.id}/position`), as('admin'), {
          confirm: true,
        })
      ).statusCode,
    ).toBe(409);
    const near = byTitle(view, 'Foto vicina');
    expect(
      (
        await call('POST', viaGrant(`/anomaly-evidence/${near.id}/position`), as('delegate'), {
          confirm: true,
        })
      ).statusCode,
    ).toBe(200);
    view = await caseOf(id);
    expect(byTitle(view, 'Foto vicina').position).toMatchObject({
      lat: 45.9502,
      lon: 13.4703,
      accuracy: 4,
      version: 1,
    });
    expect(byTitle(view, 'Foto vicina').positionToConfirm).toBe(false);

    // The delegate does not see the document for administrators, nor anything of it.
    const seen = await caseOf(id, 'delegate');
    const hidden = seen.evidence.find((e) => e.document.id === docs.admins)!;
    expect(hidden).toMatchObject({ document: { title: null }, photo: null, position: null });
    expect(
      (
        await call('POST', viaGrant(`/anomaly-evidence/${hidden.id}/position`), as('delegate'), {
          confirm: true,
        })
      ).statusCode,
    ).toBe(400);

    // Withdrawn: hidden again, and it stays in the history.
    await call('POST', own(`/anomaly-evidence/${near.id}/position`), as('admin'), {
      confirm: false,
    });
    view = await caseOf(id);
    expect(byTitle(view, 'Foto vicina').position).toBeNull();
    expect(view.history.map((h) => h.kind)).toEqual(
      expect.arrayContaining(['POSITION_CONFIRMED', 'POSITION_WITHDRAWN', 'ASSESSED']),
    );
  });

  it('asks evidence with a request, and takes the documents of the answer to assess', async () => {
    const id = (await cases()).cases.find((c) => !c.byDelegation)!.id;
    const asked = await call(
      'POST',
      viaGrant(`/anomaly-cases/${id}/evidence-requests`),
      as('delegate'),
      { message: 'Mandate una foto della coltura con la posizione (dato dimostrativo)' },
    );
    expect(asked.statusCode).toBe(201);
    const requestId = asked.json<{ data: { id: string } }>().data.id;
    let view = await caseOf(id);
    expect(view.state).toBe('EVIDENCE_REQUESTED');
    expect(view.requests).toEqual([expect.objectContaining({ id: requestId, state: 'OPEN' })]);

    const answer = await call('POST', `/pac/campaign-requests/${requestId}/answers`, as('admin'), {
      documentId: docs.official,
    });
    expect(answer.statusCode).toBe(201);
    view = await caseOf(id);
    const fromAnswer = view.evidence.find((e) => e.document.id === docs.official)!;
    expect(fromAnswer).toMatchObject({ fromAnswer: true, quality: 'TO_ASSESS' });

    expect(
      (await call('POST', own(`/anomaly-cases/${id}/state`), as('admin'), { state: 'IN_REVIEW' }))
        .statusCode,
    ).toBe(200);
    expect((await caseOf(id)).state).toBe('IN_REVIEW');
  });

  it('is closed only by the company, never without an outcome, and reopened with a reason', async () => {
    const id = (await cases()).cases.find((c) => !c.byDelegation)!.id;
    // The delegate cannot reach the closing at all.
    expect(
      (
        await call('POST', viaGrant(`/anomaly-cases/${id}/close`), as('delegate'), {
          outcome: 'chiuso',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await call('POST', own(`/anomaly-cases/${id}/close`), as('member'), { outcome: 'chiuso' }))
        .statusCode,
    ).toBe(403);
    // Closing without an outcome.
    const empty = await call('POST', own(`/anomaly-cases/${id}/close`), as('admin'), {
      outcome: ' ',
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json<{ error: { code: string } }>().error.code).toBe('PAC_CASE_OUTCOME_REQUIRED');

    const closed = await call('POST', own(`/anomaly-cases/${id}/close`), as('admin'), {
      outcome: 'Domanda corretta con la modifica (dato dimostrativo)',
      outcomeDocumentId: docs.outcome,
    });
    expect(closed.statusCode).toBe(200);
    let view = await caseOf(id);
    expect(view.state).toBe('CLOSED');
    expect(view.outcome).toContain('corretta');
    expect((await deadlineOf(id))?.status).toBe('CLOSED');
    for (const e of view.evidence) expect(e.positionToConfirm).toBe(false);

    // Closed: nothing changes until it is reopened, with a reason.
    expect(
      (await call('PATCH', own(`/anomaly-cases/${id}`), as('admin'), { severity: 'LOW' }))
        .statusCode,
    ).toBe(409);
    expect(
      (await call('POST', own(`/anomaly-cases/${id}/reopen`), as('admin'), { reason: '' }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await call('POST', own(`/anomaly-cases/${id}/reopen`), as('admin'), {
          reason: 'AGEA ha chiesto un’altra foto (dato dimostrativo)',
        })
      ).statusCode,
    ).toBe(200);
    view = await caseOf(id);
    expect(view).toMatchObject({ state: 'IN_REVIEW', outcome: null });
    expect((await deadlineOf(id))?.status).toBe('OPEN');
    expect(view.history.map((h) => h.kind)).toEqual(
      expect.arrayContaining(['OPENED', 'DEADLINE', 'REQUESTED', 'CLOSED', 'REOPENED']),
    );
  });

  it('never changes the history of a case', async () => {
    const event = await prisma.pacAnomalyEvent.findFirstOrThrow({ where: { orgId: org.farm } });
    await expect(
      prisma.pacAnomalyEvent.update({ where: { id: event.id }, data: { note: 'cambiata' } }),
    ).rejects.toThrow();
    const [{ app: appRole }] = await prisma.$queryRaw<Array<{ app: boolean }>>`
      SELECT NOT has_table_privilege(current_user, 'pac_anomaly_event', 'DELETE') AS app`;
    if (appRole) {
      await expect(prisma.pacAnomalyEvent.delete({ where: { id: event.id } })).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});
