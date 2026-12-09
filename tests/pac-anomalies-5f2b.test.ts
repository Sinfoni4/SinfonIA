/**
 * Fase 5F-2B (PAC-08): the PDF of an anomaly case (recorded with its SHA-256 and checked like the
 * dossiers), the anomalies in the dossier of the campaign (and so their evidence in the delivery
 * package), and what people hear in chat: the administrators a case of the delegate, the person
 * who follows a case, who opened a case its closing and reopening. Coordinates are written only
 * for positions confirmed as evidence, and only to who sees the document.
 */
import { createHash, randomUUID } from 'node:crypto';

import { decodePDFRawStream, PDFDocument, PDFRawStream } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import {
  formatCaseAssigned,
  formatCaseClosed,
  formatCaseOpened,
  PacCaseAssignedHandler,
  PacCaseClosedHandler,
  PacCaseOpenedHandler,
} from '../src/core/outbox/pac-anomaly.handler.js';
import { createDossier } from '../src/core/pac/pac-dossier.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { italianToday } from '../src/core/practice/request-reminders.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { ClaimedOutboxMessage } from '../src/data/repositories/outbox.repository.js';
import type { ImageMeta } from '../src/shared/exif.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const DAY_MS = 86_400_000;

const WIN_ANSI: Record<number, string> = {
  0x80: '€',
  0x91: '‘',
  0x92: '’',
  0x93: '“',
  0x94: '”',
  0x95: '•',
  0x96: '–',
  0x97: '—',
};

/** The text drawn in a PDF of pdf-lib (standard fonts: WinAnsi strings in hex). */
async function pdfText(content: Buffer): Promise<string> {
  const pdf = await PDFDocument.load(content);
  const parts: string[] = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const source = Buffer.from(decodePDFRawStream(object).decode()).toString('latin1');
    for (const m of source.matchAll(/<([0-9A-Fa-f]*)> Tj/g)) {
      parts.push(
        [...Buffer.from(m[1], 'hex')].map((b) => WIN_ANSI[b] ?? String.fromCharCode(b)).join(''),
      );
    }
  }
  return parts.join('\n');
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

describe.runIf(Boolean(DATABASE_URL))('anomaly cases in PDFs and in chat (Fase 5F-2B)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  const YEAR = 2095;
  const CAA = `CAA anomalie PDF ${run}`;
  const FARM = `Azienda anomalie PDF ${run}`;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { admin: '', operator: '', member: '', delegate: '' };
  const docs = { near: '', admins: '', official: '', outcome: '' };
  let plot = '';
  let grantId = '';
  let campaign = '';
  const cases = { byDelegate: '', byAdmin: '' };
  const today = italianToday(new Date());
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
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    headers: Record<string, string>,
    payload?: object,
  ) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const viaGrant = (path: string) => `/grants/${grantId}/pac${path}`;
  const outbox = (tenantId: string, eventType: string) =>
    prisma.outboxMessage.findMany({
      where: { tenantId, eventType },
      orderBy: { createdAt: 'asc' },
    });
  const message = (tenantId: string, payload: object) =>
    ({ tenantId, payload }) as unknown as ClaimedOutboxMessage;

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (await tenants.createTenant({ name: FARM, module: 'agri' })).id;
    org.caa = (await tenants.createTenant({ name: CAA, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['land', 'pac_campaign'] },
    });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pac5f2b.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.delegate = await user(org.caa, 'delegate', 'OPERATOR');
    plot = (
      await prisma.fieldPlot.create({
        data: { orgId: org.farm, name: `Vigna ${run}`, refLat: 45.95, refLon: 13.47 },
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
          contentHash: createHash('sha256').update(title).digest('hex'),
          ocrStatus: 'COMPLETED',
          ...(image ? { imageMeta: image } : {}),
        },
      });
      return d.id;
    };
    const gps = (lat: number, lon: number): ImageMeta => ({
      hasExif: true,
      takenAt: '2020-06-01T10:00:00',
      takenOffset: '+02:00',
      gps: { lat, lon, altitude: 60, accuracy: 4 },
      make: 'Samsung',
      model: 'SM-A546B',
      software: null,
    });
    docs.near = await document(`Foto vigna ${run}`, 'ORGANIZATION', gps(45.9502, 13.4703));
    docs.admins = await document(`Foto riservata ${run}`, 'ADMINS', gps(45.9501, 13.4701));
    docs.official = await document(`Comunicazione AGEA ${run}`, 'ORGANIZATION');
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
      PORT: '3032',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-pac-5f2b',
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

  it('tells the administrators a case of the delegate, without its description', async () => {
    const res = await call('POST', viaGrant(`/campaigns/${campaign}/anomalies`), as('delegate'), {
      kind: 'AMS_SIGNAL',
      source: 'app AGEA',
      receivedOn: isoDay(today),
      description: 'Coltura diversa da quella dichiarata (dato dimostrativo)',
      plotIds: [plot],
      dueDate: nextMonth,
      dueSource: 'messaggio nell’app AGEA',
    });
    expect(res.statusCode).toBe(201);
    cases.byDelegate = res.json<{ data: { id: string } }>().data.id;
    const notices = await outbox(org.farm, 'PAC_CASE_OPENED');
    expect(notices.map((n) => n.payload)).toEqual([{ caseId: cases.byDelegate }]);
    // Nobody follows it yet: nobody hears it is theirs.
    expect(await outbox(org.farm, 'PAC_CASE_ASSIGNED')).toEqual([]);

    const text = formatCaseOpened({
      kind: 'AMS_SIGNAL',
      source: 'app AGEA',
      dueDate: new Date(`${nextMonth}T00:00:00Z`),
      dueDocumentId: null,
      campaign: { year: YEAR },
      from: CAA,
      url: 'https://esempio.invalid/app/campagne-pac',
    });
    expect(text).toContain(`${CAA} ha aperto un’anomalia sulla campagna PAC ${YEAR}`);
    expect(text).toContain('Segnalazione AMS da app AGEA.');
    expect(text).toContain('(da verificare)');
    expect(text).not.toContain('dichiarata');
    const deliveries = await new PacCaseOpenedHandler(prisma, {}).resolveDeliveries(
      message(org.farm, { caseId: cases.byDelegate }),
    );
    expect(Array.isArray(deliveries)).toBe(true);
  });

  it('tells the person a case is theirs, never when they chose themselves', async () => {
    const mine = await call('POST', `/pac/campaigns/${campaign}/anomalies`, as('admin'), {
      kind: 'CHECK',
      source: 'verbale (dato dimostrativo)',
      receivedOn: isoDay(today),
      description: 'Controllo in loco (dato dimostrativo)',
      assigneeId: people.admin,
    });
    expect(mine.statusCode).toBe(201);
    cases.byAdmin = mine.json<{ data: { id: string } }>().data.id;
    expect(await outbox(org.farm, 'PAC_CASE_ASSIGNED')).toEqual([]);
    // A person of the company opening a case: the administrators are not told.
    expect((await outbox(org.farm, 'PAC_CASE_OPENED')).length).toBe(1);

    const given = await call('PATCH', `/pac/anomaly-cases/${cases.byAdmin}`, as('admin'), {
      assigneeId: people.operator,
    });
    expect(given.statusCode).toBe(200);
    const notices = await outbox(org.farm, 'PAC_CASE_ASSIGNED');
    expect(notices.map((n) => n.payload)).toEqual([
      { caseId: cases.byAdmin, userId: people.operator },
    ]);
    const handler = new PacCaseAssignedHandler(prisma, {});
    expect(
      Array.isArray(
        await handler.resolveDeliveries(
          message(org.farm, { caseId: cases.byAdmin, userId: people.operator }),
        ),
      ),
    ).toBe(true);
    // Given to someone else in between: the old notice says nothing.
    await call('PATCH', `/pac/anomaly-cases/${cases.byAdmin}`, as('admin'), {
      assigneeId: people.admin,
    });
    expect(
      await handler.resolveDeliveries(
        message(org.farm, { caseId: cases.byAdmin, userId: people.operator }),
      ),
    ).toEqual([]);
    expect(
      formatCaseAssigned({
        kind: 'CHECK',
        source: 'verbale',
        dueDate: null,
        dueDocumentId: null,
        campaign: { year: YEAR },
      }),
    ).toContain(`Segui tu un’anomalia della campagna PAC ${YEAR}`);
  });

  it('writes the PDF of a case, with coordinates only once confirmed, and checks it', async () => {
    const id = cases.byDelegate;
    expect(
      (
        await call('POST', `/pac/anomaly-cases/${id}/evidence`, as('admin'), {
          documentIds: [docs.near, docs.admins],
        })
      ).statusCode,
    ).toBe(201);
    await call('PATCH', `/pac/anomaly-cases/${id}`, as('admin'), {
      dueDate: nextMonth,
      dueSource: 'messaggio nell’app AGEA',
      dueDocumentId: docs.official,
    });
    const before = await call('GET', `/pac/anomaly-cases/${id}/pdf`, as('admin'));
    expect(before.statusCode).toBe(200);
    expect(await pdfText(before.rawPayload)).not.toContain('45.950200');

    const view = (await call('GET', `/pac/campaigns/${campaign}/anomalies`, as('admin')))
      .json<{
        data: {
          cases: Array<{ id: string; evidence: Array<{ id: string; document: { id: string } }> }>;
        };
      }>()
      .data.cases.find((c) => c.id === id)!;
    for (const e of view.evidence) {
      expect(
        (
          await call('POST', `/pac/anomaly-evidence/${e.id}/position`, as('admin'), {
            confirm: true,
          })
        ).statusCode,
      ).toBe(200);
    }

    const res = await call('GET', `/pac/anomaly-cases/${id}/pdf`, as('admin'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    const sha256 = createHash('sha256').update(res.rawPayload).digest('hex');
    expect(res.headers['x-sha256']).toBe(sha256);
    const text = await pdfText(res.rawPayload);
    expect(text).toContain(`Anomalia PAC ${YEAR} – ${FARM}`);
    expect(text).toContain('Coltura diversa da quella dichiarata');
    expect(text).toContain('45.950200, 13.470300');
    expect(text).toContain(`Foto riservata ${run}`);
    expect(text).toContain(`Comunicazione AGEA ${run}`);
    expect(text).toContain('confermata');
    expect(text).toContain('Posizione usata come prova');
    expect(text).toContain('non è un attestato di conformità');
    const recorded = await prisma.registerExport.findFirst({
      where: { orgId: org.farm, feature: 'pac_case', sha256 },
    });
    expect(recorded?.filters).toMatchObject({ campaignId: campaign, caseId: id, year: YEAR });

    // «Verifica un file» on the campaign knows it.
    const verify = await call('POST', `/pac/campaigns/${campaign}/dossiers/verify`, as('admin'), {
      fileName: 'anomalia.pdf',
      mimeType: 'application/pdf',
      contentBase64: res.rawPayload.toString('base64'),
    });
    expect(
      verify.json<{ data: { match: { fileName: string } | null } }>().data.match,
    ).not.toBeNull();

    // Members download it as the dossier; the delegate needs EXPORT.
    expect((await call('GET', `/pac/anomaly-cases/${id}/pdf`, as('member'))).statusCode).toBe(200);
    expect(
      (await call('GET', viaGrant(`/anomaly-cases/${id}/pdf`), as('delegate'))).statusCode,
    ).toBe(403);
    await prisma.accessGrant.update({
      where: { id: grantId },
      data: { operations: ['READ', 'UPDATE', 'EXPORT'] },
    });
    const theirs = await call('GET', viaGrant(`/anomaly-cases/${id}/pdf`), as('delegate'));
    expect(theirs.statusCode).toBe(200);
    const seen = await pdfText(theirs.rawPayload);
    expect(seen).toContain('45.950200, 13.470300');
    // The document for administrators: neither its title nor its position.
    expect(seen).not.toContain(`Foto riservata ${run}`);
    expect(seen).not.toContain('45.950100');
    expect(seen).toContain('documento riservato');
    expect(seen).toContain(`tramite la delega a ${CAA}`);
  });

  it('puts the anomalies in the dossier, closed ones too, and their evidence in the package', async () => {
    const id = cases.byDelegate;
    const closed = await call('POST', `/pac/anomaly-cases/${id}/close`, as('admin'), {
      outcome: 'Domanda corretta (dato dimostrativo)',
      outcomeDocumentId: docs.outcome,
    });
    expect(closed.statusCode).toBe(200);
    const res = await call('GET', `/pac/campaigns/${campaign}/dossier`, as('admin'));
    expect(res.statusCode).toBe(200);
    const text = await pdfText(res.rawPayload);
    expect(text).toContain('Anomalie');
    expect(text).toContain('Prove delle anomalie');
    // A cell wraps on more lines.
    expect(text.replace(/\s+/g, ' ')).toContain(
      'Segnalazione AMS da app AGEA (aperta tramite delega)',
    );
    expect(text).toContain('Domanda corretta (dato dimostrativo)');
    expect(text).toContain(`Esito AGEA ${run}`);
    expect(text).toContain('45.950200, 13.470300');

    const dossier = await createDossier(
      prisma,
      {
        orgId: org.farm,
        userId: people.admin,
        reach: { documents: 'all', practices: 'all' },
      } as Parameters<typeof createDossier>[1],
      campaign,
    );
    const photo = dossier.documents.find((d) => d.documentId === docs.near);
    expect(photo?.citedIn.some((w) => w.startsWith('prova dell’anomalia A'))).toBe(true);
    expect(photo?.file?.fileName).toBe(`Foto vigna ${run}.jpg`);
    const outcome = dossier.documents.find((d) => d.documentId === docs.outcome);
    expect(outcome?.citedIn.some((w) => w.startsWith('esito dell’anomalia A'))).toBe(true);
  });

  it('tells who opened a case that the company closed and reopened it', async () => {
    const id = cases.byDelegate;
    const closedNotices = await outbox(org.caa, 'PAC_CASE_CLOSED');
    expect(closedNotices.map((n) => n.payload)).toEqual([{ caseId: id, userId: people.delegate }]);
    const closedHandler = new PacCaseClosedHandler(prisma, {}, 'https://esempio.invalid/app');
    expect(
      Array.isArray(
        await closedHandler.resolveDeliveries(
          message(org.caa, { caseId: id, userId: people.delegate }),
        ),
      ),
    ).toBe(true);
    const text = formatCaseClosed({
      kind: 'AMS_SIGNAL',
      source: 'app AGEA',
      dueDate: null,
      dueDocumentId: null,
      campaign: { year: YEAR },
      company: FARM,
      reopened: false,
      url: `https://esempio.invalid/app/deleghe/${grantId}/campagne-pac?campagna=${campaign}`,
    });
    expect(text).toContain(`${FARM} ha chiuso un’anomalia della campagna PAC ${YEAR}`);
    expect(text).not.toContain('Domanda corretta');

    const reopened = await call('POST', `/pac/anomaly-cases/${id}/reopen`, as('admin'), {
      reason: 'Serve un’altra foto (dato dimostrativo)',
    });
    expect(reopened.statusCode).toBe(200);
    expect((await outbox(org.caa, 'PAC_CASE_REOPENED')).map((n) => n.payload)).toEqual([
      { caseId: id, userId: people.delegate },
    ]);
    // Reopened: the notice of the closing says nothing any more.
    expect(
      await closedHandler.resolveDeliveries(
        message(org.caa, { caseId: id, userId: people.delegate }),
      ),
    ).toEqual([]);
    const reopenedHandler = new PacCaseClosedHandler(prisma, {}, undefined, true);
    expect(reopenedHandler.eventType).toBe('PAC_CASE_REOPENED');
    // Without the delegation, the delegate hears nothing.
    await prisma.accessGrant.update({
      where: { id: grantId },
      data: { status: 'REVOKED', revokedAt: new Date() },
    });
    expect(
      await reopenedHandler.resolveDeliveries(
        message(org.caa, { caseId: id, userId: people.delegate }),
      ),
    ).toEqual([]);
    // The company closing its own case: nobody else to tell.
    await call('POST', `/pac/anomaly-cases/${cases.byAdmin}/close`, as('admin'), {
      outcome: 'Nessun seguito (dato dimostrativo)',
    });
    expect((await outbox(org.farm, 'PAC_CASE_CLOSED')).length).toBe(0);
  });
});
