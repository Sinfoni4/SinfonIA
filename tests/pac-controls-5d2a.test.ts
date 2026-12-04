/**
 * Fase 5D-2A (PAC-09): periodic verifications of the items of a CAP checklist (never changed, only
 * cancelled), external controls, non-conformities and corrective actions with their deadlines.
 * Nothing here blocks the campaign, and nothing says that the company complies.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../src/core/compliance/compliance.dates.js';
import { createPlatformIntervention } from '../src/core/pac/pac-interventions.js';
import { addMonths, nextReview } from '../src/core/pac/pac-review.js';
import {
  changeRuleState,
  createRule,
  getRule,
  newVersion,
} from '../src/core/pac/pac-rules.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const day = (iso: string) => parseIsoDate(iso)!;

describe('periodic verification of a CAP item (Fase 5D-2A)', () => {
  it('adds months, keeping the day or the last of the month', () => {
    expect(toIsoDate(addMonths(day('2027-01-31'), 1))).toBe('2027-02-28');
    expect(toIsoDate(addMonths(day('2028-01-31'), 1))).toBe('2028-02-29');
    expect(toIsoDate(addMonths(day('2027-11-15'), 3))).toBe('2028-02-15');
    expect(toIsoDate(addMonths(day('2027-03-31'), 12))).toBe('2028-03-31');
  });

  it('counts from the last verification, or from when the item applies; none when it does not', () => {
    const item = {
      outcome: 'APPLIES' as const,
      decision: null,
      status: 'TO_DO' as const,
      removedAt: null,
      appliesSince: day('2027-01-10'),
    };
    expect(toIsoDate(nextReview(item, 3, 'COLLECTING', null)!)).toBe('2027-04-10');
    expect(toIsoDate(nextReview(item, 3, 'DELIVERED', day('2027-03-01'))!)).toBe('2027-06-01');
    expect(nextReview(item, null, 'COLLECTING', null)).toBeNull();
    expect(nextReview(item, 3, 'CLOSED', null)).toBeNull();
    expect(nextReview({ ...item, status: 'NOT_RELEVANT' }, 3, 'COLLECTING', null)).toBeNull();
    expect(nextReview({ ...item, outcome: 'TO_VERIFY' }, 3, 'COLLECTING', null)).toBeNull();
    expect(
      toIsoDate(
        nextReview({ ...item, outcome: 'TO_VERIFY', decision: 'APPLIES' }, 3, 'DRAFT', null)!,
      ),
    ).toBe('2027-04-10');
  });
});

type Json = {
  data: Record<string, unknown> & Array<Record<string, unknown>>;
  error?: { code: string; message: string };
};

type Item = {
  id: string;
  ruleCode: string;
  effective: string;
  review: {
    everyMonths: number;
    last: { date: string; outcome: string } | null;
    next: string | null;
  };
};

type Controls = {
  canCheck: boolean;
  checks: Array<{
    id: string;
    ruleCode: string;
    outcome: string;
    byDelegation: boolean;
    cancelled: { reason: string } | null;
    documents: Array<{ title: string | null }>;
    nonconformityId: string | null;
  }>;
  inspections: Array<{
    id: string;
    outcome: string;
    items: Array<{ ruleCode: string }>;
    documents: Array<{ linkId: string; title: string | null }>;
  }>;
  nonconformities: Array<{
    id: string;
    source: string;
    state: string;
    ruleCode: string | null;
    resolved: { selfVerified: boolean } | null;
    actions: Array<{ id: string; status: string; late: boolean; responsible: { label: string } }>;
  }>;
  people: Array<{ id: string }>;
};

describe.runIf(Boolean(DATABASE_URL))(
  'controls of the CAP campaigns (Fase 5D-2A) with PostgreSQL',
  () => {
    const run = randomUUID().slice(0, 8).toUpperCase();
    const YEAR = 2029;
    const CODE = `D2-BCAA-${run}`;
    const INTERVENTION = `ECO-D2-${run}`;
    let prisma: PrismaClient;
    let app: ReturnType<typeof buildServer>;
    const org = { farm: '', studio: '' };
    const people = { admin: '', member: '', consultant: '', author: '', validator: '' };
    const grants = { read: '', write: '' };
    let ruleId = '';
    let interventionId = '';
    let campaign = '';
    let report = '';
    let itemId = '';

    const as = (who: 'admin' | 'member' | 'consultant') => {
      const of = {
        admin: ['farm', 'ADMIN'],
        member: ['farm', 'MEMBER'],
        consultant: ['studio', 'ADMIN'],
      } as const;
      const [o, role] = of[who];
      return authHeaders(org[o], people[who], role);
    };
    const call = async (
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
      url: string,
      headers: Record<string, string>,
      payload?: object,
    ) => {
      const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json<Json>() };
    };
    const item = async () => {
      const res = await call('GET', `/pac/campaigns/${campaign}/checklist`, as('admin'));
      expect(res.status).toBe(200);
      return (res.body.data.items as Item[]).find((i) => i.ruleCode === CODE)!;
    };
    const controls = async () => {
      const res = await call('GET', `/pac/campaigns/${campaign}/controls`, as('admin'));
      expect(res.status).toBe(200);
      return res.body.data as unknown as Controls;
    };
    const reviewDeadline = () =>
      prisma.complianceDeadline.findUnique({ where: { pacReviewItemId: itemId } });

    beforeAll(async () => {
      prisma = createPrismaClient(DATABASE_URL!);
      await prisma.$connect();
      const tenants = new TenantRepository(prisma);
      const users = new UserRepository(prisma);
      org.farm = (await tenants.createTenant({ name: `Azienda 5D2 ${run}`, module: 'agri' })).id;
      org.studio = (await tenants.createTenant({ name: `CAA 5D2 ${run}`, module: 'generic' })).id;
      const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER') =>
        (await users.createUser(orgId, { email: `${name}-${run}@pac5d2.local`, role })).id;
      people.admin = await user(org.farm, 'admin', 'ADMIN');
      people.member = await user(org.farm, 'member', 'MEMBER');
      people.consultant = await user(org.studio, 'consultant', 'ADMIN');
      people.author = await user(org.studio, 'author', 'ADMIN');
      people.validator = await user(org.studio, 'validator', 'ADMIN');
      await prisma.tenant.update({
        where: { id: org.farm },
        data: { enabledFeatures: ['land', 'pac_campaign'] },
      });
      report = (
        await prisma.companyDocument.create({
          data: {
            orgId: org.farm,
            title: `Verbale di controllo ${run} (dato dimostrativo)`,
            category: 'identity',
            source: 'dashboard',
          },
        })
      ).id;
      const until = new Date(Date.now() + 60 * 86_400_000);
      const grant = async (operations: Array<'READ' | 'UPDATE'>) =>
        (
          await prisma.accessGrant.create({
            data: {
              grantorOrgId: org.farm,
              granteeType: 'USER',
              granteeUserId: people.consultant,
              scope: { types: ['pac', 'documents'] },
              operations,
              validUntil: until,
            },
          })
        ).id;
      grants.read = await grant(['READ']);
      grants.write = await grant(['READ', 'UPDATE']);
      interventionId = (
        await createPlatformIntervention(
          prisma,
          { userId: people.author },
          { code: INTERVENTION, name: 'Ecoschema di prova (dato dimostrativo)', type: 'ECOSCHEME' },
        )
      ).id;

      const cfg = loadConfig({
        NODE_ENV: 'test',
        PORT: '3030',
        DATABASE_URL: DATABASE_URL!,
        SERVICE_NAME: 'sinfonia-pac-5d2',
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
      // The rule leaves the published ones, so it never weighs on other campaigns of the test DB.
      if (ruleId) {
        const published = await prisma.pacRuleVersion.findMany({
          where: { ruleId, state: 'PUBLISHED' },
        });
        for (const v of published) {
          await changeRuleState(prisma, { userId: people.validator }, v.id, {
            to: 'RETIRED',
            reason: 'fine del test',
          });
        }
      }
      await app?.close();
      await prisma?.$disconnect();
    });

    it('keeps the periodic verification in a version, from 1 to 12 months, locked outside a draft', async () => {
      const content = {
        title: 'Copertura minima del suolo (dato dimostrativo)',
        scope: 'CONDITIONALITY' as const,
        reference: 'BCAA 6',
        interventionCodes: [INTERVENTION],
        evidence: ['Foto della copertura'],
        certainty: 'CONFIRMED' as const,
        sources: [{ reference: `DM di prova ${run} (dato dimostrativo)` }],
      };
      await expect(
        createRule(
          prisma,
          { userId: people.author },
          { ...content, code: `${CODE}-X`, reviewEveryMonths: 13 },
        ),
      ).rejects.toThrow(/da 1 a 12 mesi/);
      const created = await createRule(
        prisma,
        { userId: people.author },
        { ...content, code: CODE, reviewEveryMonths: 3 },
      );
      ruleId = created.id;
      expect((await getRule(prisma, { userId: people.author }, ruleId)).versions[0]).toMatchObject({
        reviewEveryMonths: 3,
      });
      await expect(
        prisma.pacRuleVersion.update({
          where: { id: created.versionId },
          data: { reviewEveryMonths: 0 },
        }),
      ).rejects.toThrow();
      await changeRuleState(prisma, { userId: people.author }, created.versionId, {
        to: 'IN_REVIEW',
      });
      await expect(
        prisma.pacRuleVersion.update({
          where: { id: created.versionId },
          data: { reviewEveryMonths: 6 },
        }),
      ).rejects.toThrow(/outside a draft/);
      await changeRuleState(prisma, { userId: people.validator }, created.versionId, {
        to: 'PUBLISHED',
      });
      const next = await newVersion(prisma, { userId: people.author }, ruleId);
      const copy = await prisma.pacRuleVersion.findUniqueOrThrow({ where: { id: next.id } });
      expect(copy.reviewEveryMonths).toBe(3);
      await prisma.pacRuleVersion.delete({ where: { id: next.id } });
    });

    it('records verifications that move the next one; they are only cancelled, with the reason', async () => {
      const created = await call('POST', '/pac/campaigns', as('admin'), { year: YEAR });
      expect(created.status).toBe(201);
      campaign = created.body.data.id as string;
      expect(
        (
          await call('POST', `/pac/campaigns/${campaign}/interventions`, as('admin'), {
            interventionId,
            status: 'REQUESTED',
          })
        ).status,
      ).toBe(201);
      let it0 = await item();
      itemId = it0.id;
      const fromToday = toIsoDate(addMonths(day(todayInRome()), 3));
      expect(it0).toMatchObject({
        effective: 'APPLIES',
        review: { everyMonths: 3, last: null, next: fromToday },
      });
      let deadline = await reviewDeadline();
      expect(deadline).toMatchObject({ category: 'PAC', certainty: 'CONFIRMED', status: 'OPEN' });
      expect(toIsoDate(deadline!.dueDate)).toBe(fromToday);
      expect(deadline!.title).toContain('non è una scadenza di legge');

      const check = (headers: Record<string, string>, body: object, base = '/pac') =>
        call('POST', `${base}/checklist-items/${itemId}/checks`, headers, body);
      expect(
        (await check(as('member'), { checkedOn: '2026-11-01', outcome: 'NO_FINDINGS' })).status,
      ).toBe(403);
      expect(
        (
          await check(
            as('consultant'),
            { checkedOn: '2026-11-01', outcome: 'NO_FINDINGS' },
            `/grants/${grants.read}/pac`,
          )
        ).status,
      ).toBe(403);
      expect(
        (await check(as('admin'), { checkedOn: '2099-01-01', outcome: 'NO_FINDINGS' })).status,
      ).toBe(400);
      expect(
        (await check(as('admin'), { checkedOn: '2026-11-01', outcome: 'NON_CONFORMITY' })).status,
      ).toBe(400);

      const first = await check(as('admin'), {
        checkedOn: '2026-11-01',
        outcome: 'NO_FINDINGS',
        notes: 'Copertura presente (dato dimostrativo)',
        documentIds: [report],
      });
      expect(first.status).toBe(201);
      const second = await check(
        as('consultant'),
        { checkedOn: '2026-11-20', outcome: 'NOT_VERIFIABLE', notes: 'campo allagato' },
        `/grants/${grants.write}/pac`,
      );
      expect(second.status).toBe(201);
      it0 = await item();
      expect(it0.review).toMatchObject({
        last: { date: '2026-11-20', outcome: 'NOT_VERIFIABLE' },
        next: '2027-02-20',
      });
      deadline = await reviewDeadline();
      expect(toIsoDate(deadline!.dueDate)).toBe('2027-02-20');

      let view = await controls();
      expect(view.checks.map((c) => [c.outcome, c.byDelegation, c.documents.length])).toEqual([
        ['NOT_VERIFIABLE', true, 0],
        ['NO_FINDINGS', false, 1],
      ]);

      // Never changed: only cancelled, once, with the reason.
      const secondId = second.body.data.id as string;
      await expect(
        prisma.pacCheck.update({ where: { id: secondId }, data: { notes: 'cambiata' } }),
      ).rejects.toThrow();
      const [{ app: appRole }] = await prisma.$queryRaw<Array<{ app: boolean }>>`
      SELECT NOT has_table_privilege(current_user, 'pac_check', 'DELETE') AS app`;
      if (appRole) {
        await expect(prisma.pacCheck.delete({ where: { id: secondId } })).rejects.toThrow(
          /permission denied/,
        );
      }
      expect((await call('POST', `/pac/checks/${secondId}/cancel`, as('admin'), {})).status).toBe(
        400,
      );
      expect(
        (
          await call('POST', `/pac/checks/${secondId}/cancel`, as('admin'), {
            reason: 'data sbagliata (dato dimostrativo)',
          })
        ).status,
      ).toBe(200);
      expect(
        (await call('POST', `/pac/checks/${secondId}/cancel`, as('admin'), { reason: 'ancora' }))
          .status,
      ).toBe(409);
      it0 = await item();
      expect(it0.review).toMatchObject({
        last: { date: '2026-11-01', outcome: 'NO_FINDINGS' },
        next: '2027-02-01',
      });
      view = await controls();
      expect(view.checks[0].cancelled?.reason).toBe('data sbagliata (dato dimostrativo)');

      const events = await prisma.pacChecklistEvent.findMany({
        where: { campaignId: campaign, kind: { in: ['CHECKED', 'CHECK_CANCELLED'] } },
        orderBy: { createdAt: 'asc' },
      });
      expect(events.map((e) => [e.kind, e.byDelegation])).toEqual([
        ['CHECKED', false],
        ['CHECKED', true],
        ['CHECK_CANCELLED', false],
      ]);
    });

    it('opens a non-conformity from a verification, with actions, deadlines and «autoverifica»', async () => {
      const res = await call('POST', `/pac/checklist-items/${itemId}/checks`, as('admin'), {
        checkedOn: '2026-12-01',
        outcome: 'NON_CONFORMITY',
        notes: 'Suolo nudo su metà dell’appezzamento (dato dimostrativo)',
      });
      expect(res.status).toBe(201);
      const ncId = res.body.data.nonconformityId as string;
      let view = await controls();
      expect(view.nonconformities[0]).toMatchObject({
        id: ncId,
        source: 'CHECK',
        state: 'OPEN',
        ruleCode: CODE,
      });
      let campaignView = await call('GET', `/pac/campaigns/${campaign}`, as('admin'));
      expect(campaignView.body.data.checks).toContainEqual({
        code: 'NONCONFORMITY_OPEN',
        count: 1,
      });

      expect(
        (await call('POST', `/pac/nonconformities/${ncId}/resolve`, as('admin'), { note: 'ok' }))
          .status,
      ).toBe(409);
      // A delegate does not name the people of the company.
      expect(
        (
          await call(
            'POST',
            `/grants/${grants.write}/pac/nonconformities/${ncId}/actions`,
            as('consultant'),
            {
              description: 'Seminare una cover crop',
              responsibleUserId: people.admin,
              dueDate: '2027-01-15',
            },
          )
        ).status,
      ).toBe(400);
      const added = await call('POST', `/pac/nonconformities/${ncId}/actions`, as('admin'), {
        description: 'Seminare una cover crop (dato dimostrativo)',
        responsibleUserId: people.admin,
        dueDate: '2027-01-15',
      });
      expect(added.status).toBe(201);
      const actionId = added.body.data.id as string;
      let actionDeadline = await prisma.complianceDeadline.findUnique({
        where: { pacActionId: actionId },
      });
      expect(actionDeadline).toMatchObject({
        status: 'OPEN',
        certainty: 'CONFIRMED',
        userId: people.admin,
      });
      expect(toIsoDate(actionDeadline!.dueDate)).toBe('2027-01-15');
      view = await controls();
      expect(view.nonconformities[0].state).toBe('IN_PROGRESS');
      expect(view.people.map((p) => p.id)).toContain(people.admin);

      // The check with a non-conformity that has actions is not cancelled.
      expect(
        (
          await call('POST', `/pac/checks/${res.body.data.id as string}/cancel`, as('admin'), {
            reason: 'prova',
          })
        ).status,
      ).toBe(409);
      expect(
        (await call('POST', `/pac/nonconformities/${ncId}/resolve`, as('admin'), { note: 'ok' }))
          .body.error?.code,
      ).toBe('PAC_ACTIONS_OPEN');
      expect(
        (
          await call('POST', `/pac/corrective-actions/${actionId}/done`, as('admin'), {
            doneOn: '2026-12-02',
            note: 'Seminato (dato dimostrativo)',
            documentIds: [report],
          })
        ).status,
      ).toBe(200);
      actionDeadline = await prisma.complianceDeadline.findUnique({
        where: { pacActionId: actionId },
      });
      expect(actionDeadline?.status).toBe('CLOSED');
      const resolved = await call('POST', `/pac/nonconformities/${ncId}/resolve`, as('admin'), {
        note: 'Visto in campo il 02/12 (dato dimostrativo)',
      });
      expect(resolved.status).toBe(200);
      expect(resolved.body.data.selfVerified).toBe(true);
      view = await controls();
      expect(view.nonconformities[0]).toMatchObject({
        state: 'RESOLVED',
        resolved: { selfVerified: true },
      });

      // By hand, with an action already late: a warning, never a block; closed, its deadline closes.
      const manual = await call('POST', `/pac/campaigns/${campaign}/nonconformities`, as('admin'), {
        description: 'Registro non aggiornato (dato dimostrativo)',
      });
      expect(manual.status).toBe(201);
      const manualId = manual.body.data.id as string;
      const late = await call('POST', `/pac/nonconformities/${manualId}/actions`, as('admin'), {
        description: 'Aggiornare il registro',
        responsibleName: 'Consulente esterno (dato dimostrativo)',
        dueDate: '2026-01-15',
      });
      expect(late.status).toBe(201);
      campaignView = await call('GET', `/pac/campaigns/${campaign}`, as('admin'));
      expect(campaignView.body.data.checks).toContainEqual({ code: 'ACTION_LATE', count: 1 });
      view = await controls();
      expect(view.nonconformities.find((n) => n.id === manualId)?.actions[0]).toMatchObject({
        late: true,
        responsible: { label: 'Consulente esterno (dato dimostrativo)' },
      });
      expect(
        (await call('POST', `/pac/nonconformities/${manualId}/close`, as('admin'), {})).status,
      ).toBe(400);
      expect(
        (
          await call('POST', `/pac/nonconformities/${manualId}/close`, as('admin'), {
            reason: 'Registro già aggiornato da un’altra parte (dato dimostrativo)',
          })
        ).status,
      ).toBe(200);
      const lateId = late.body.data.id as string;
      expect(
        (await prisma.complianceDeadline.findUnique({ where: { pacActionId: lateId } }))?.status,
      ).toBe('CLOSED');
      expect(
        (
          await call('POST', `/pac/nonconformities/${manualId}/reopen`, as('admin'), {
            reason: 'In realtà manca ancora (dato dimostrativo)',
          })
        ).status,
      ).toBe(200);
      expect(
        (await prisma.complianceDeadline.findUnique({ where: { pacActionId: lateId } }))?.status,
      ).toBe('OPEN');
      view = await controls();
      expect(view.nonconformities.find((n) => n.id === manualId)?.state).toBe('IN_PROGRESS');

      const audit = await prisma.auditLog.findMany({
        where: { tenantId: org.farm, eventType: { startsWith: 'PAC_NONCONFORMITY' } },
        select: { eventType: true },
      });
      expect(audit.map((a) => a.eventType).sort()).toEqual([
        'PAC_NONCONFORMITY_CLOSED',
        'PAC_NONCONFORMITY_OPENED',
        'PAC_NONCONFORMITY_OPENED',
        'PAC_NONCONFORMITY_REOPENED',
        'PAC_NONCONFORMITY_RESOLVED',
      ]);
    });

    it('records controls even after the campaign is closed, when verifications stop', async () => {
      const created = await call('POST', `/pac/campaigns/${campaign}/inspections`, as('admin'), {
        inspectedOn: '2026-11-25',
        body: 'Organismo pagatore (dato dimostrativo)',
        kind: 'ON_SITE',
        itemIds: [itemId],
      });
      expect(created.status).toBe(201);
      const inspectionId = created.body.data.id as string;
      expect(
        (
          await call('POST', `/pac/campaigns/${campaign}/inspections`, as('member'), {
            inspectedOn: '2026-11-25',
            body: 'X',
            kind: 'ON_SITE',
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await call('PATCH', `/pac/inspections/${inspectionId}`, as('admin'), {
            outcome: 'FINDINGS',
            notes: 'Verbale arrivato (dato dimostrativo)',
          })
        ).status,
      ).toBe(200);
      const linked = await call('POST', `/pac/inspections/${inspectionId}/documents`, as('admin'), {
        documentId: report,
      });
      expect(linked.status).toBe(201);
      expect(
        (
          await call('POST', `/pac/inspections/${inspectionId}/documents`, as('admin'), {
            documentId: report,
          })
        ).status,
      ).toBe(409);
      let view = await controls();
      expect(view.inspections[0]).toMatchObject({
        outcome: 'FINDINGS',
        items: [{ ruleCode: CODE }],
        documents: [{ title: expect.stringContaining('Verbale') as unknown }],
      });
      // The documents of a verification stay with it.
      const checkLink = await prisma.pacRecordDocument.findFirstOrThrow({
        where: { orgId: org.farm, checkId: { not: null } },
      });
      expect(
        (await call('DELETE', `/pac/record-documents/${checkLink.id}`, as('admin'))).status,
      ).toBe(409);
      expect(
        (
          await call(
            'DELETE',
            `/pac/record-documents/${linked.body.data.id as string}`,
            as('admin'),
          )
        ).status,
      ).toBe(200);
      const fromControl = await call(
        'POST',
        `/pac/campaigns/${campaign}/nonconformities`,
        as('admin'),
        {
          description: 'Rilievo del verbale (dato dimostrativo)',
          inspectionId,
          itemId,
        },
      );
      expect(fromControl.status).toBe(201);

      // Closed: the periodic verification ends, controls go on.
      expect(
        (
          await call('POST', `/pac/campaigns/${campaign}/state`, as('admin'), {
            to: 'CLOSED',
            reason: 'campagna di prova (dato dimostrativo)',
          })
        ).status,
      ).toBe(200);
      expect((await reviewDeadline())?.status).toBe('CLOSED');
      const refused = await call('POST', `/pac/checklist-items/${itemId}/checks`, as('admin'), {
        checkedOn: '2026-12-01',
        outcome: 'NO_FINDINGS',
      });
      expect(refused.status).toBe(409);
      expect(refused.body.error?.code).toBe('PAC_LOCKED');
      view = await controls();
      expect(view.canCheck).toBe(false);
      expect(
        (
          await call('POST', `/pac/campaigns/${campaign}/inspections`, as('admin'), {
            inspectedOn: '2026-12-03',
            body: 'Ente certificatore (dato dimostrativo)',
            kind: 'DOCUMENTARY',
            outcome: 'NO_FINDINGS',
          })
        ).status,
      ).toBe(201);
      const events = await prisma.pacChecklistEvent.findMany({
        where: { campaignId: campaign, kind: { startsWith: 'INSPECTION' } },
        orderBy: { createdAt: 'asc' },
      });
      expect(events.map((e) => e.kind)).toEqual([
        'INSPECTION_ADDED',
        'INSPECTION_CHANGED',
        'INSPECTION_ADDED',
      ]);
    });
  },
);
