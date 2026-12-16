/**
 * Fase b: upload links for external people. Who may make a link for which target, what the page
 * of the link shows (the organization and the message, nothing else), files kept in «Da smistare»
 * with the target proposed, the limit of files, expiry, revocation, the same answer for every link
 * not in force, and the rights of the maker that the link never exceeds.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { createPrismaPrincipalResolver } from '../src/core/authz/authorization.service.js';
import { CompanyDocumentService } from '../src/core/documents/company-document.service.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { hashToken, UploadLinkService } from '../src/core/upload-links/upload-link.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient, UserRole } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

const PDF = Buffer.from('%PDF-1.4\n% preventivo (dato di prova)\n%%EOF\n');

/** The answers these tests read, loosely: each route fills only its own fields. */
type Data = {
  token: string;
  link: { id: string; state: string; filesReceived: number };
  organization: string;
  label: string;
  message: string | null;
  remaining: number;
  received: boolean;
  items: Array<{
    id: string;
    toSort: boolean;
    source: string;
    link: { label: string; proposal: { kind: string; title: string } | null } | null;
  }>;
  toSort: boolean;
  state: string;
  practice: { id: string } | null;
} & Array<{ id: string; label: string; state: string; mine: boolean }>;

type Who = { userId: string; role: UserRole; org?: string };

describe.runIf(Boolean(DATABASE_URL))('upload links for external people', () => {
  const run = randomUUID().slice(0, 8).toLowerCase();
  const storage = new LocalStorageService(mkdtempSync(path.join(tmpdir(), 'upload-links-')));
  const sender = new SimulatedEmailSender();
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let now = new Date();
  let orgId = '';
  let otherOrgId = '';
  const people = { admin: '', member: '', other: '', stranger: '' };
  const practices = { admin: '', member: '', other: '' };
  let recordId = '';

  const call = async (
    method: 'GET' | 'POST',
    url: string,
    who: { userId: string; role: UserRole; org?: string } | null,
    payload?: object,
    headers: Record<string, string> = {},
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: { ...(who ? authHeaders(who.org ?? orgId, who.userId, who.role) : {}), ...headers },
      ...(payload ? { payload } : {}),
    });
    return {
      status: res.statusCode,
      body: res.json<{ data: Data; error?: { code: string; message: string } }>(),
    };
  };
  const admin = () => ({ userId: people.admin, role: 'ADMIN' as const });
  const member = () => ({ userId: people.member, role: 'MEMBER' as const });
  const file = (name = 'preventivo.pdf', content = PDF) => ({
    fileName: name,
    mimeType: 'application/pdf',
    contentBase64: content.toString('base64'),
  });
  const send = (token: string, body = file()) =>
    call('POST', '/upload-links/upload', null, body, { 'x-upload-token': token });
  const makeLink = async (
    who: Who = admin(),
    target: object = { kind: 'practice', practiceId: practices.admin },
    extra = {},
  ) => {
    const res = await call('POST', '/upload-links', who, {
      target,
      label: 'Studio Rossi (dato di prova)',
      message: 'Carica il preventivo firmato',
      ...extra,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data;
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    orgId = (
      await tenants.createTenant({ name: `Azienda link ${run} (dato di prova)`, module: 'artisan' })
    ).id;
    otherOrgId = (
      await tenants.createTenant({
        name: `Altra azienda link ${run} (dato di prova)`,
        module: 'generic',
      })
    ).id;
    await prisma.tenant.update({
      where: { id: orgId },
      data: { enabledFeatures: ['trade_licenses'] },
    });
    people.admin = (
      await users.createUser(orgId, { email: `admin-${run}@link.test`, role: 'ADMIN' })
    ).id;
    people.member = (
      await users.createUser(orgId, { email: `socio-${run}@link.test`, role: 'MEMBER' })
    ).id;
    people.other = (
      await users.createUser(orgId, { email: `altro-${run}@link.test`, role: 'MEMBER' })
    ).id;
    people.stranger = (
      await users.createUser(otherOrgId, { email: `fuori-${run}@link.test`, role: 'ADMIN' })
    ).id;
    const practice = async (userId: string, name: string) =>
      (
        await prisma.practice.create({
          data: { tenantId: orgId, userId, payload: { schemaVersion: 2, name } },
        })
      ).id;
    practices.admin = await practice(people.admin, 'Ristrutturazione (dato di prova)');
    practices.member = await practice(people.member, 'Pratica del socio (dato di prova)');
    practices.other = await practice(people.other, 'Pratica di un altro (dato di prova)');

    const documents = new CompanyDocumentService(prisma, {
      storage,
      retryFailedOcr: false,
      ocrService: { processDocument: () => Promise.reject(new Error('no OCR in this test')) },
    });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3050',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-upload-links',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      RATE_LIMIT_AUTH_PER_MINUTE: '100000',
      ...TEST_AUTH_ENV,
    });
    const service = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      storage,
      documentService: documents,
      uploadLinks: new UploadLinkService(prisma, {
        documents,
        principals: createPrismaPrincipalResolver(prisma),
        sender,
        appUrl: 'https://sinfonia.test/app',
        now: () => now,
      }),
      practiceService: service,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: service }),
      contextService: new ContextService(service),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
    });
    await app.ready();
    const record = await call('POST', '/sector/trade_licenses/records', admin(), {
      kind: 'license',
      data: {
        holder: 'Mario (dato di prova)',
        licenseType: 'plant_protection',
        issuedOn: '2026-01-10',
        expiresOn: '2031-01-10',
      },
    });
    expect(record.status, JSON.stringify(record.body)).toBe(201);
    recordId = (record.body.data as unknown as { id: string }).id;
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('lets staff make links for any target, a member only for their own practices', async () => {
    const made = await makeLink();
    expect(made.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(made.link.state).toBe('active');
    // Only the hash is kept.
    const row = await prisma.uploadLink.findUniqueOrThrow({ where: { id: made.link.id } });
    expect(row.tokenHash).toBe(hashToken(made.token));
    expect(JSON.stringify(row)).not.toContain(made.token);

    await makeLink(admin(), { kind: 'record', feature: 'trade_licenses', recordId });
    await makeLink(member(), { kind: 'practice', practiceId: practices.member });
    const refused = (target: object, who: Who = member()) =>
      call('POST', '/upload-links', who, { target, label: 'Esterno' });
    expect((await refused({ kind: 'practice', practiceId: practices.other })).status).toBe(404);
    expect((await refused({ kind: 'record', feature: 'trade_licenses', recordId })).status).toBe(
      403,
    );
    // Another organization never reaches these targets.
    const stranger = { userId: people.stranger, role: 'ADMIN' as const, org: otherOrgId };
    expect(
      (await refused({ kind: 'practice', practiceId: practices.admin }, stranger)).status,
    ).toBe(404);
    expect(
      (await refused({ kind: 'record', feature: 'trade_licenses', recordId }, stranger)).status,
    ).toBe(404);

    // The list: all of them for staff, one's own for a member.
    const staffList = await call('GET', `/upload-links?practiceId=${practices.member}`, admin());
    expect(staffList.body.data).toHaveLength(1);
    const own = await call('GET', `/upload-links?practiceId=${practices.member}`, member());
    expect(own.body.data.map((l) => l.mine)).toEqual([true]);
  });

  it('shows only the organization and the message, and keeps files in «Da smistare»', async () => {
    sender.sent.length = 0;
    const made = await makeLink(
      admin(),
      { kind: 'practice', practiceId: practices.admin },
      { maxFiles: 2 },
    );
    const opened = await call('POST', '/upload-links/open', null, { token: made.token });
    expect(opened.status).toBe(200);
    expect(opened.body.data).toEqual({
      organization: `Azienda link ${run} (dato di prova)`,
      label: 'Studio Rossi (dato di prova)',
      message: 'Carica il preventivo firmato',
      expiresAt: expect.any(String) as unknown,
      remaining: 2,
    });
    expect(JSON.stringify(opened.body)).not.toContain('Ristrutturazione');

    const first = await send(made.token);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.data).toEqual({ received: true, remaining: 1 });
    // A refused file gives its place back.
    const bad = await send(made.token, file('virus.exe', Buffer.from('MZ\x90\x00 not a document')));
    expect(bad.status).toBe(415);
    expect((await send(made.token, file('secondo.pdf'))).body.data.remaining).toBe(0);
    // Used up: the same answer as a wrong link.
    const full = await send(made.token, file('terzo.pdf'));
    expect(full.status).toBe(404);
    expect(full.body.error?.code).toBe('UPLOAD_LINK_UNAVAILABLE');

    const list = await call('GET', '/documents?toSort=true', admin());
    const fromLink = list.body.data.items.filter((d) => d.source === 'link');
    expect(fromLink).toHaveLength(2);
    expect(fromLink[0].link).toEqual({
      label: 'Studio Rossi (dato di prova)',
      proposal: {
        kind: 'practice',
        practiceId: practices.admin,
        title: 'Ristrutturazione (dato di prova)',
      },
    });
    // One notice to the maker for the batch, not one per file; sent apart from the upload.
    await vi.waitFor(() =>
      expect(sender.sent.filter((m) => m.to === `admin-${run}@link.test`)).toHaveLength(1),
    );
    expect(sender.sent[0].text).toContain('Da smistare');

    // Confirmed where proposed: the practice, and out of «Da smistare».
    const sorted = await call('POST', `/documents/${fromLink[0].id}/sort`, admin(), {
      kind: 'practice',
      practiceId: practices.admin,
    });
    expect(sorted.status, JSON.stringify(sorted.body)).toBe(200);
    expect(sorted.body.data).toMatchObject({ toSort: false, practice: { id: practices.admin } });
    const audit = await prisma.auditLog.findMany({
      where: {
        tenantId: orgId,
        eventType: { in: ['UPLOAD_LINK_CREATED', 'UPLOAD_LINK_FILE_RECEIVED'] },
      },
    });
    expect(audit.filter((a) => a.eventType === 'UPLOAD_LINK_FILE_RECEIVED')).toHaveLength(2);
  });

  it('gives the same answer for a wrong, expired or revoked link', async () => {
    const wrong = await call('POST', '/upload-links/open', null, { token: 'x'.repeat(43) });
    const short = await call('POST', '/upload-links/open', null, { token: 'abc' });
    const made = await makeLink();
    now = new Date(Date.now() + 8 * 86_400_000);
    const expired = await call('POST', '/upload-links/open', null, { token: made.token });
    now = new Date();
    const fresh = await makeLink();
    const revoked = await call('POST', `/upload-links/${fresh.link.id}/revoke`, admin());
    expect(revoked.body.data.state).toBe('revoked');
    expect((await call('POST', `/upload-links/${fresh.link.id}/revoke`, admin())).status).toBe(409);
    const afterRevoke = await send(fresh.token);
    const answers = [wrong, short, expired, afterRevoke];
    expect(answers.map((a) => a.status)).toEqual([404, 404, 404, 404]);
    expect(new Set(answers.map((a) => a.body.error?.message)).size).toBe(1);
    // A member revokes only their own links.
    const others = await makeLink();
    expect((await call('POST', `/upload-links/${others.link.id}/revoke`, member())).status).toBe(
      404,
    );
  });

  it('stops when the maker may no longer upload, and proposes the entry of a register', async () => {
    const made = await makeLink(member(), { kind: 'practice', practiceId: practices.member });
    await prisma.membership.updateMany({
      where: { userId: people.member, orgId },
      data: { status: 'SUSPENDED' },
    });
    expect((await send(made.token)).status).toBe(404);
    await prisma.membership.updateMany({
      where: { userId: people.member, orgId },
      data: { status: 'ACTIVE' },
    });
    expect((await send(made.token)).status).toBe(201);

    const forRecord = await makeLink(admin(), {
      kind: 'record',
      feature: 'trade_licenses',
      recordId,
    });
    expect((await send(forRecord.token, file('patentino.pdf'))).status).toBe(201);
    const list = await call('GET', '/documents?toSort=true', admin());
    const proposal = list.body.data.items.find((d) => d.link?.proposal?.kind === 'record');
    expect(proposal?.link?.proposal).toMatchObject({
      kind: 'record',
      title: expect.any(String) as unknown,
    });
    const sorted = await call('POST', `/documents/${proposal!.id}/sort`, admin(), {
      kind: 'record',
      feature: 'trade_licenses',
      recordId,
    });
    expect(sorted.status, JSON.stringify(sorted.body)).toBe(200);
    expect(await prisma.sectorRecordAttachment.count({ where: { recordId } })).toBe(1);
  });
});
