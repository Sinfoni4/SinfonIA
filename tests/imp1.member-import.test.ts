/**
 * Fase IMP-1: the preview of an import of member companies, from a file of the association or
 * from the platform console. Nothing is saved; the association never learns which companies
 * already use SinfonIA. Data in this file are «dato di prova».
 */
import { randomInt, randomUUID } from 'node:crypto';

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import {
  MEMBER_TEMPLATE_HEADERS,
  memberTemplateCsv,
  previewMemberImport,
  type MemberImportPreview,
} from '../src/core/network/member-import.js';
import { elevenDigitCheck } from '../src/core/organization/company-identifiers.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

/** A partita IVA with a correct check digit, different at every run. */
function vat(): string {
  const first10 = String(randomInt(1_000_000_000, 9_999_999_999));
  return first10 + String(elevenDigitCheck(first10));
}

const csv = (rows: string[][]) =>
  Buffer.from([MEMBER_TEMPLATE_HEADERS.join(';'), ...rows.map((r) => r.join(';'))].join('\r\n'));

describe('the template of the import of member companies', () => {
  it('has the columns of the import and a valid example row', () => {
    const lines = memberTemplateCsv().replace(String.fromCharCode(0xfeff), '').trim().split('\r\n');
    expect(lines[0]).toBe(MEMBER_TEMPLATE_HEADERS.join(';'));
    const example = lines[1].split(';');
    expect(example[1]).toMatch(/^\d{11}$/);
    expect(elevenDigitCheck(example[1].slice(0, 10))).toBe(Number(example[1][10]));
  });
});

describe.runIf(Boolean(DATABASE_URL))('preview of the import of member companies (IMP-1)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let networkId: string;
  let networkAdmin: string;
  let networkOperator: string;
  let companyId: string;
  let companyAdmin: string;
  const vats = {
    network: vat(),
    member: vat(),
    pending: vat(),
    existing: vat(),
    suspended: vat(),
    twice: vat(),
    fresh: vat(),
    takenName: vat(),
  };
  const ids: Record<string, string> = {};

  const preview = (viewer: 'network' | 'platform', rows: string[][]) =>
    previewMemberImport(prisma, {
      networkId,
      viewer,
      file: { fileName: 'aderenti.csv', content: csv(rows) },
    });

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    networkId = (await tenants.createTenant({ name: `Associazione import ${run}` })).id;
    await prisma.tenant.update({
      where: { id: networkId },
      data: { type: 'TRADE_ASSOCIATION', vatNumber: vats.network },
    });
    networkAdmin = (
      await users.createUser(networkId, { email: `ass-admin-${run}@imp1.local`, role: 'ADMIN' })
    ).id;
    networkOperator = (
      await users.createUser(networkId, { email: `ass-op-${run}@imp1.local`, role: 'OPERATOR' })
    ).id;
    const company = async (key: keyof typeof vats, name: string) => {
      const id = (await tenants.createTenant({ name: `${name} ${run}` })).id;
      await prisma.tenant.update({ where: { id }, data: { vatNumber: vats[key] } });
      ids[key] = id;
      return id;
    };
    await company('member', 'Aderente');
    await company('pending', 'Invitata');
    companyId = await company('existing', 'Già sulla piattaforma');
    companyAdmin = (
      await users.createUser(companyId, { email: `impresa-${run}@imp1.local`, role: 'ADMIN' })
    ).id;
    await company('suspended', 'Sospesa');
    await prisma.tenant.update({ where: { id: ids.suspended }, data: { status: 'SUSPENDED' } });
    await company('twice', 'Doppia A');
    const second = (await tenants.createTenant({ name: `Doppia B ${run}` })).id;
    await prisma.tenant.update({ where: { id: second }, data: { vatNumber: vats.twice } });
    await prisma.organizationRelation.createMany({
      data: [
        {
          parentOrgId: networkId,
          childOrgId: ids.member,
          status: 'ACTIVE',
          requestedBy: networkAdmin,
          startedAt: new Date(),
        },
        { parentOrgId: networkId, childOrgId: ids.pending, requestedBy: networkAdmin },
      ],
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3014',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-imp1',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const practices = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      practiceService: practices,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: practices }),
      contextService: new ContextService(practices),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  const rows = () => [
    [`Nuova Trasporti ${run}`, vats.fresh, '', 'Portogruaro', 'Autotrasporto', 'a@prova.test'],
    [`Altro nome ${run}`, vats.existing, '', '', '', 'b@prova.test'],
    [`Aderente ${run}`, vats.member, '', '', '', 'c@prova.test'],
    [`Invitata ${run}`, vats.pending, '', '', '', 'd@prova.test'],
    [`Ripetuta ${run}`, vats.fresh, '', '', '', 'e@prova.test'],
    [`Sospesa ${run}`, vats.suspended, '', '', '', 'f@prova.test'],
    [`Doppia ${run}`, vats.twice, '', '', '', 'g@prova.test'],
    [`Aderente ${run}`, vats.takenName, '', '', '', 'h@prova.test'],
    ['X', '12345678901', 'ABC', '', '', 'non-una-email'],
    [`Associazione import ${run}`, vats.network, '', '', '', 'i@prova.test'],
    ['', '', '', '', '', ''],
  ];

  const byLine = (p: MemberImportPreview) => new Map(p.rows.map((r) => [r.line, r]));

  it('says row by row what the import would do, and shows the platform which companies exist', async () => {
    const result = await preview('platform', rows());
    const r = byLine(result);
    expect(result.network).toBe(`Associazione import ${run}`);
    expect(result.kind).toBe('network');
    expect(r.get(2)).toMatchObject({ status: 'INVITE', existing: false, vatNumber: vats.fresh });
    expect(r.get(3)).toMatchObject({ status: 'INVITE', existing: true });
    expect(r.get(4)).toMatchObject({ status: 'MEMBER' });
    expect(r.get(5)).toMatchObject({ status: 'PENDING' });
    expect(r.get(6)).toMatchObject({ status: 'REPEATED' });
    expect(r.get(7)).toMatchObject({ status: 'CHECK', existing: true });
    expect(r.get(7)!.errors.join(' ')).toContain('non attiva');
    expect(r.get(8)!.status).toBe('CHECK');
    expect(r.get(8)!.errors.join(' ')).toContain('2 organizzazioni');
    expect(r.get(9)!.status).toBe('CHECK');
    expect(r.get(9)!.errors.join(' ')).toContain('Nome già usato');
    expect(r.get(10)!.status).toBe('ERROR');
    expect(r.get(10)!.errors).toEqual(
      expect.arrayContaining([
        'Ragione sociale: da 2 a 120 caratteri',
        'Partita IVA non valida: servono 11 cifre corrette.',
        'Email del referente non valida',
      ]),
    );
    expect(r.get(11)).toMatchObject({ status: 'ERROR' });
    // The empty line is skipped.
    expect(r.has(12)).toBe(false);
    expect(result.counts).toEqual({
      INVITE: 2,
      MEMBER: 1,
      PENDING: 1,
      REPEATED: 1,
      CHECK: 3,
      ERROR: 2,
    });
    expect(result.newCompanies).toBe(1);
  });

  it('never tells the association whether a company is already on the platform', async () => {
    const result = await preview('network', rows());
    const r = byLine(result);
    expect(r.get(2)).toEqual({
      line: 2,
      name: `Nuova Trasporti ${run}`,
      vatNumber: vats.fresh,
      status: 'INVITE',
      errors: [],
    });
    expect(r.get(3)).toEqual({
      line: 3,
      name: `Altro nome ${run}`,
      vatNumber: vats.existing,
      status: 'INVITE',
      errors: [],
    });
    for (const line of [7, 8, 9]) {
      expect(r.get(line)!.errors).toEqual(['Da verificare con la piattaforma']);
    }
    expect(result.newCompanies).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('existing');
    expect(JSON.stringify(result)).not.toContain('Già sulla piattaforma');
  });

  it('saves nothing', async () => {
    const before = await prisma.tenant.count({ where: { vatNumber: vats.fresh } });
    const relations = await prisma.organizationRelation.count({
      where: { parentOrgId: networkId },
    });
    await preview('platform', rows());
    expect(await prisma.tenant.count({ where: { vatNumber: vats.fresh } })).toBe(before);
    expect(await prisma.organizationRelation.count({ where: { parentOrgId: networkId } })).toBe(
      relations,
    );
    expect(before).toBe(0);
  });

  it('reads Excel files and Italian headers in any case, and refuses a file without the columns', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Aderenti');
    sheet.addRow(['RAGIONE SOCIALE', 'P.IVA', 'E-mail referente']);
    sheet.addRow([`Excel srl ${run}`, `IT${vats.fresh}`, 'x@prova.test']);
    const content = Buffer.from(await workbook.xlsx.writeBuffer());
    const result = await previewMemberImport(prisma, {
      networkId,
      viewer: 'network',
      file: { fileName: 'aderenti.xlsx', content },
    });
    expect(result.rows).toEqual([
      expect.objectContaining({ line: 2, status: 'INVITE', vatNumber: vats.fresh }),
    ]);
    await expect(
      previewMemberImport(prisma, {
        networkId,
        viewer: 'network',
        file: { fileName: 'altro.csv', content: Buffer.from('Nome;Comune\r\nA;B') },
      }),
    ).rejects.toThrow('Mancano le colonne');
    await expect(
      previewMemberImport(prisma, {
        networkId,
        viewer: 'network',
        file: { fileName: 'aderenti.pdf', content: Buffer.from('x') },
      }),
    ).rejects.toThrow('Formato non letto');
  });

  it('is open to the administrators of the association only, and to the console', async () => {
    const payload = {
      fileName: 'aderenti.csv',
      contentBase64: csv(rows()).toString('base64'),
    };
    const post = (url: string, headers: Record<string, string>) =>
      app.inject({ method: 'POST', url, headers, payload });
    const ok = await post(
      '/network/members/import/preview',
      authHeaders(networkId, networkAdmin, 'ADMIN'),
    );
    expect(ok.statusCode).toBe(200);
    const data = ok.json<{ data: MemberImportPreview }>().data;
    expect(data.counts.INVITE).toBe(2);
    expect(JSON.stringify(data)).not.toContain('existing');
    expect(
      (
        await post(
          '/network/members/import/preview',
          authHeaders(networkId, networkOperator, 'OPERATOR'),
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (await post('/network/members/import/preview', authHeaders(companyId, companyAdmin)))
        .statusCode,
    ).toBe(403);
    const template = await app.inject({
      method: 'GET',
      url: '/network/members/import/template',
      headers: authHeaders(networkId, networkAdmin, 'ADMIN'),
    });
    expect(template.json<{ data: { fileName: string } }>().data.fileName).toBe(
      'modello-imprese-aderenti.csv',
    );
    // The console route needs a platform token: an organization token is refused.
    expect(
      (
        await post(
          `/platform/organizations/${networkId}/member-import/preview`,
          authHeaders(networkId, networkAdmin, 'ADMIN'),
        )
      ).statusCode,
    ).toBe(401);
  });

  it('works for a CAA too, with the companies that delegate it in place of the members', async () => {
    const caaVat = vat();
    const caaId = (await new TenantRepository(prisma).createTenant({ name: `CAA import ${run}` }))
      .id;
    await prisma.tenant.update({ where: { id: caaId }, data: { type: 'CAA', vatNumber: caaVat } });
    await prisma.accessGrant.createMany({
      data: [
        {
          grantorOrgId: ids.member,
          granteeType: 'ORGANIZATION',
          granteeOrgId: caaId,
          scope: { pac: true },
          operations: ['READ'],
          validUntil: new Date(Date.now() + 86_400_000),
        },
        {
          // Expired: no longer counts.
          grantorOrgId: ids.pending,
          granteeType: 'ORGANIZATION',
          granteeOrgId: caaId,
          scope: { pac: true },
          operations: ['READ'],
          validFrom: new Date(Date.now() - 2 * 86_400_000),
          validUntil: new Date(Date.now() - 86_400_000),
        },
      ],
    });
    const result = await previewMemberImport(prisma, {
      networkId: caaId,
      viewer: 'network',
      file: {
        fileName: 'aziende.csv',
        content: csv([
          [`Aderente ${run}`, vats.member, '', '', '', 'c@prova.test'],
          [`Invitata ${run}`, vats.pending, '', '', '', 'd@prova.test'],
          [`CAA import ${run}`, caaVat, '', '', '', 'i@prova.test'],
        ]),
      },
    });
    const r = byLine(result);
    expect(result.kind).toBe('caa');
    expect(r.get(2)!.status).toBe('MEMBER');
    // The membership of the association does not count for the CAA.
    expect(r.get(3)!.status).toBe('INVITE');
    expect(r.get(4)!.errors).toEqual(['È la partita IVA del CAA stesso']);
  });

  it('works for networks only', async () => {
    await expect(
      previewMemberImport(prisma, {
        networkId: companyId,
        viewer: 'platform',
        file: { fileName: 'aderenti.csv', content: csv(rows()) },
      }),
    ).rejects.toThrow('solo per reti');
  });
});
