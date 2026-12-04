/**
 * Fase 5D-2B: the dossier of a CAP campaign, a PDF of what SinfonIA holds about it, recorded with
 * its SHA-256 so a file can be checked later. An extract, never a statement of compliance: the
 * documents a person may not see are cited without title nor fingerprint; a delegation needs
 * EXPORT; the organization's exports switch is respected.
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
import { createPlatformIntervention } from '../src/core/pac/pac-interventions.js';
import { changeRuleState, createRule } from '../src/core/pac/pac-rules.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';
import { sectionsPdf } from '../src/shared/table-file.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

/** The characters of WinAnsi that are not Latin-1 (the ones the dossier uses). */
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

describe('a PDF of sections (Fase 5D-2B)', () => {
  it('numbers the pages, repeats a long table on the next page and says when a table is empty', async () => {
    const rows = [
      ['Voce', 'Testo'],
      ...Array.from({ length: 80 }, (_, n) => [`V${n}`, 'x '.repeat(60)]),
    ];
    const content = await sectionsPdf({
      title: 'Dossier di prova',
      cover: ['Azienda: Prova', 'Una riga molto lunga '.repeat(30)],
      footer: 'piè di pagina',
      sections: [
        { heading: 'Lunga', note: 'Una nota.', rows },
        { heading: 'Vuota', rows: [['A', 'B']] },
      ],
    });
    const pdf = await PDFDocument.load(content);
    const pages = pdf.getPageCount();
    expect(pages).toBeGreaterThan(2);
    const text = await pdfText(content);
    expect(text).toContain(`Pagina ${pages} di ${pages}`);
    expect(text).toContain('Lunga (segue)');
    expect(text).toContain('Nessun dato.');
    expect(text).toContain('piè di pagina');
    expect(text).toContain('V79');
  });

  it('keeps a date, a code and an e-mail whole in a narrow column', async () => {
    const long = 'testo lungo che va a capo '.repeat(12);
    const content = await sectionsPdf({
      title: 'Colonne',
      cover: [],
      footer: 'x',
      sections: [
        {
          heading: 'Verifiche',
          rows: [
            ['Data', 'Voce', 'Versione', 'Note', 'Chi', 'Altro'],
            ['21/11/2026', 'CGO2-497D49', '1', long, 'titolare-497d49@esempio.local', long],
          ],
        },
      ],
    });
    const lines = (await pdfText(content)).split('\n');
    for (const whole of [
      '21/11/2026',
      'CGO2-497D49',
      'Versione',
      'titolare-497d49@esempio.local',
    ]) {
      expect(lines).toContain(whole);
    }
  });
});

describe.runIf(Boolean(DATABASE_URL))(
  'the dossier of a CAP campaign (Fase 5D-2B) with PostgreSQL',
  () => {
    const run = randomUUID().slice(0, 8).toUpperCase();
    const YEAR = 2030;
    const CODE = `D2B-${run}`;
    const INTERVENTION = `ECO-D2B-${run}`;
    const FARM = `Azienda dossier ${run}`;
    const HASH = { open: 'a1'.repeat(32), admins: 'b2'.repeat(32) };
    let prisma: PrismaClient;
    let app: ReturnType<typeof buildServer>;
    const org = { farm: '', studio: '' };
    const people = { admin: '', member: '', consultant: '', author: '', validator: '' };
    const grants = { read: '', exporting: '' };
    const docs = { open: '', admins: '' };
    let ruleId = '';
    let campaign = '';
    let other = '';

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
      method: 'GET' | 'POST',
      url: string,
      headers: Record<string, string>,
      payload?: object,
    ) => {
      const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
      return res;
    };
    const verify = (
      base: string,
      headers: Record<string, string>,
      content: Buffer,
      id = campaign,
    ) =>
      call('POST', `${base}/campaigns/${id}/dossiers/verify`, headers, {
        fileName: 'dossier.pdf',
        mimeType: 'application/pdf',
        contentBase64: content.toString('base64'),
      });

    beforeAll(async () => {
      prisma = createPrismaClient(DATABASE_URL!);
      await prisma.$connect();
      const tenants = new TenantRepository(prisma);
      const users = new UserRepository(prisma);
      org.farm = (await tenants.createTenant({ name: FARM, module: 'agri' })).id;
      org.studio = (
        await tenants.createTenant({ name: `CAA dossier ${run}`, module: 'generic' })
      ).id;
      const user = async (orgId: string, name: string, role: 'ADMIN' | 'MEMBER') =>
        (await users.createUser(orgId, { email: `${name}-${run}@pac5d2b.local`, role })).id;
      people.admin = await user(org.farm, 'admin', 'ADMIN');
      people.member = await user(org.farm, 'member', 'MEMBER');
      people.consultant = await user(org.studio, 'consultant', 'ADMIN');
      people.author = await user(org.studio, 'author', 'ADMIN');
      people.validator = await user(org.studio, 'validator', 'ADMIN');
      await prisma.tenant.update({
        where: { id: org.farm },
        data: { enabledFeatures: ['land', 'pac_campaign'] },
      });
      const document = async (
        title: string,
        visibility: 'ORGANIZATION' | 'ADMINS',
        hash: string,
      ) => {
        const d = await prisma.companyDocument.create({
          data: { orgId: org.farm, title, category: 'identity', source: 'dashboard', visibility },
        });
        await prisma.companyDocumentVersion.create({
          data: {
            orgId: org.farm,
            documentId: d.id,
            version: 1,
            fileName: `${title}.pdf`,
            mimeType: 'application/pdf',
            fileSize: 10,
            storagePath: `test/${d.id}`,
            contentHash: hash,
          },
        });
        return d.id;
      };
      docs.open = await document(`Registro ${run} (dato dimostrativo)`, 'ORGANIZATION', HASH.open);
      docs.admins = await document(`Contratto riservato ${run}`, 'ADMINS', HASH.admins);
      const until = new Date(Date.now() + 60 * 86_400_000);
      const grant = async (operations: Array<'READ' | 'EXPORT'>) =>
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
      grants.exporting = await grant(['READ', 'EXPORT']);
      const interventionId = (
        await createPlatformIntervention(
          prisma,
          { userId: people.author },
          {
            code: INTERVENTION,
            name: 'Ecoschema del dossier (dato dimostrativo)',
            type: 'ECOSCHEME',
          },
        )
      ).id;
      const created = await createRule(
        prisma,
        { userId: people.author },
        {
          code: CODE,
          title: 'Registro delle operazioni (dato dimostrativo)',
          scope: 'CONDITIONALITY',
          reference: 'CGO 1',
          interventionCodes: [INTERVENTION],
          evidence: ['Registro'],
          certainty: 'CONFIRMED',
          sources: [{ reference: `DM di prova ${run} (dato dimostrativo)` }],
        },
      );
      ruleId = created.id;
      await changeRuleState(prisma, { userId: people.author }, created.versionId, {
        to: 'IN_REVIEW',
      });
      await changeRuleState(prisma, { userId: people.validator }, created.versionId, {
        to: 'PUBLISHED',
      });

      const cfg = loadConfig({
        NODE_ENV: 'test',
        PORT: '3030',
        DATABASE_URL: DATABASE_URL!,
        SERVICE_NAME: 'sinfonia-pac-5d2b',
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

      // A campaign with an intervention, a verification with both documents and a non-conformity.
      campaign = (await call('POST', '/pac/campaigns', as('admin'), { year: YEAR })).json<{
        data: { id: string };
      }>().data.id;
      other = (await call('POST', '/pac/campaigns', as('admin'), { year: YEAR + 1 })).json<{
        data: { id: string };
      }>().data.id;
      expect(
        (
          await call('POST', `/pac/campaigns/${campaign}/interventions`, as('admin'), {
            interventionId,
            status: 'REQUESTED',
          })
        ).statusCode,
      ).toBe(201);
      const list = await call('GET', `/pac/campaigns/${campaign}/checklist`, as('admin'));
      const itemId = list
        .json<{ data: { items: Array<{ id: string; ruleCode: string }> } }>()
        .data.items.find((i) => i.ruleCode === CODE)!.id;
      expect(
        (
          await call('POST', `/pac/checklist-items/${itemId}/checks`, as('admin'), {
            checkedOn: '2026-11-01',
            outcome: 'NON_CONFORMITY',
            notes: `Registro incompleto ${run}`,
            documentIds: [docs.open, docs.admins],
          })
        ).statusCode,
      ).toBe(201);
      const controls = await call('GET', `/pac/campaigns/${campaign}/controls`, as('admin'));
      const nc = controls.json<{ data: { nonconformities: Array<{ id: string }> } }>().data
        .nonconformities[0];
      expect(
        (
          await call('POST', `/pac/nonconformities/${nc.id}/actions`, as('admin'), {
            description: `Completare il registro ${run}`,
            responsibleName: 'Luigi (dato dimostrativo)',
            dueDate: '2026-12-20',
          })
        ).statusCode,
      ).toBe(201);
    });

    afterAll(async () => {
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

    it('makes the dossier, records its SHA-256 and says it is an extract', async () => {
      const res = await call('GET', `/pac/campaigns/${campaign}/dossier`, as('admin'));
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(res.headers['content-disposition']).toMatch(
        /^attachment; filename="dossier-pac-2030-/,
      );
      const content = res.rawPayload;
      const sha256 = createHash('sha256').update(content).digest('hex');
      expect(res.headers['x-sha256']).toBe(sha256);

      const text = await pdfText(content);
      expect(text).toContain(`Dossier PAC ${YEAR} – ${FARM}`);
      expect(text).toContain('Non è un attestato di conformità');
      expect(text).toContain(INTERVENTION);
      expect(text).toContain(`${CODE} v1`);
      expect(text).toContain(`Registro incompleto ${run}`);
      expect(text).toContain(`Completare il registro ${run}`);
      expect(text).toContain('Documenti citati');
      // An administrator sees every document, with the fingerprint of its file.
      expect(text).toContain(`Contratto riservato ${run}`);
      expect(text.replace(/\s/g, '')).toContain(HASH.open);
      expect(text.replace(/\s/g, '')).toContain(HASH.admins);
      expect(text).toMatch(/Pagina 1 di \d+/);

      const recorded = await prisma.registerExport.findFirst({
        where: { orgId: org.farm, sha256 },
      });
      expect(recorded).toMatchObject({
        feature: 'pac_dossier',
        format: 'pdf',
        filters: { campaignId: campaign, year: YEAR },
        createdBy: people.admin,
      });
      const audit = await prisma.auditLog.findFirst({
        where: { tenantId: org.farm, eventType: 'PAC_DOSSIER_EXPORTED' },
      });
      expect(audit?.payload).toMatchObject({ campaignId: campaign, year: YEAR, sha256 });

      // The file is one of the dossiers of this campaign; a changed file or another campaign is not.
      const same = await verify('/pac', as('admin'), content);
      expect(same.json<{ data: { sha256: string; match: unknown } }>().data).toMatchObject({
        sha256,
        match: { fileName: recorded!.fileName },
      });
      const changed = Buffer.concat([content, Buffer.from(' ')]);
      expect(
        (await verify('/pac', as('admin'), changed)).json<{ data: { match: unknown } }>().data
          .match,
      ).toBeNull();
      expect(
        (await verify('/pac', as('admin'), content, other)).json<{ data: { match: unknown } }>()
          .data.match,
      ).toBeNull();
    });

    it('lets a member make it, without the documents they may not see', async () => {
      // A member does not read the archive: both documents are cited as reserved.
      const res = await call('GET', `/pac/campaigns/${campaign}/dossier`, as('member'));
      expect(res.statusCode).toBe(200);
      const text = await pdfText(res.rawPayload);
      expect(text).not.toContain(`Registro ${run}`);
      expect(text).not.toContain(`Contratto riservato ${run}`);
      expect(text.replace(/\s/g, '')).not.toContain(HASH.open);
      expect(text.replace(/\s/g, '')).not.toContain(HASH.admins);
      expect(text).toContain('documento riservato');
      expect(text).toContain('2 documenti riservati');
    });

    it('asks a delegation for EXPORT, and does not show the people of the company to a delegate', async () => {
      const readOnly = `/grants/${grants.read}/pac`;
      expect(
        (await call('GET', `${readOnly}/campaigns/${campaign}/dossier`, as('consultant')))
          .statusCode,
      ).toBe(403);
      expect((await verify(readOnly, as('consultant'), Buffer.from('x'))).statusCode).toBe(403);
      expect(
        (await call('GET', `${readOnly}/campaigns/${campaign}/dossiers`, as('consultant')))
          .statusCode,
      ).toBe(200);

      const exporting = `/grants/${grants.exporting}/pac`;
      const res = await call('GET', `${exporting}/campaigns/${campaign}/dossier`, as('consultant'));
      expect(res.statusCode).toBe(200);
      const text = await pdfText(res.rawPayload);
      expect(text).toContain(`tramite la delega a CAA dossier ${run}`);
      expect(text).not.toContain(`Contratto riservato ${run}`);
      expect(text).toContain(`Registro ${run}`);
      expect(text).toContain('È citato anche un documento riservato');
      expect(
        (await verify(exporting, as('consultant'), res.rawPayload)).json<{
          data: { match: unknown };
        }>().data.match,
      ).not.toBeNull();

      const theirs = (
        await call('GET', `${exporting}/campaigns/${campaign}/dossiers`, as('consultant'))
      ).json<{
        data: Array<{ by: string | null }>;
      }>().data;
      expect(theirs.length).toBeGreaterThanOrEqual(3);
      expect(theirs.every((d) => d.by === null)).toBe(true);
      const own = (await call('GET', `/pac/campaigns/${campaign}/dossiers`, as('admin'))).json<{
        data: Array<{ by: string | null; sha256: string }>;
      }>().data;
      expect(own.map((d) => d.by?.toLowerCase())).toContain(
        `admin-${run}@pac5d2b.local`.toLowerCase(),
      );
      const otherList = (await call('GET', `/pac/campaigns/${other}/dossiers`, as('admin'))).json<{
        data: unknown[];
      }>().data;
      expect(otherList).toEqual([]);
    });

    it('respects the exports switch of the organization', async () => {
      await prisma.tenant.update({
        where: { id: org.farm },
        data: { disabledFeatures: ['exports'] },
      });
      try {
        const res = await call('GET', `/pac/campaigns/${campaign}/dossier`, as('admin'));
        expect(res.statusCode).toBe(403);
        expect(res.json<{ error: { code: string } }>().error.code).toBe('FEATURE_DISABLED');
      } finally {
        await prisma.tenant.update({ where: { id: org.farm }, data: { disabledFeatures: [] } });
      }
    });
  },
);
