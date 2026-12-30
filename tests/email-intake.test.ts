/**
 * Upload by email (documenti@): the checks on the sender (only the verdict of our provider counts),
 * automatic emails never answered, files into the archive in «Da smistare» with the checks of the
 * dashboard, a person in several organizations choosing one from the dashboard, and the files of
 * «Da smistare» put in a practice, in an entry of a register, or left in the archive.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { emailIntakeSettings, loadConfig } from '../src/config/config.js';
import { createPrismaPrincipalResolver } from '../src/core/authz/authorization.service.js';
import { CompanyDocumentService } from '../src/core/documents/company-document.service.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import {
  authVerdict,
  isAutomatic,
  isOurServer,
  srsOriginalDomain,
} from '../src/core/email-intake/email-intake.checks.js';
import { readMailbox, type Mailbox } from '../src/core/email-intake/email-intake.mailbox.js';
import { EmailIntakeService } from '../src/core/email-intake/email-intake.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';

import type { PrismaClient, UserRole } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
const AUTHSERV = 'mx.provider.test';
const INTAKE = 'documenti@synfonia.test';

describe('the checks on an email', () => {
  const ours = (results: string) => `${AUTHSERV}; ${results}`;

  const settings = {
    authservId: AUTHSERV,
    source: 'authentication-results' as const,
    intakeDomain: 'synfonia.test',
  };
  const plain = (lines: string[]) => ({
    authenticationResults: lines,
    arcAuthenticationResults: [],
  });

  it('trusts only the verdict of our provider', () => {
    const verdict = (lines: string[]) => authVerdict(plain(lines), settings, 'a@esempio.it');
    expect(verdict([ours('dmarc=pass header.from=esempio.it')])).toEqual({
      pass: true,
      by: 'dmarc',
      via: 'authentication-results',
    });
    expect(verdict([ours('dkim=pass header.d=mail.esempio.it; spf=fail')])).toMatchObject({
      pass: true,
      by: 'dkim',
    });
    expect(verdict([ours('spf=pass (ok) smtp.mailfrom=b@esempio.it')])).toMatchObject({
      pass: true,
      by: 'spf',
    });
    // Not aligned with the sender, failed, or written by someone else: not verified.
    expect(verdict([ours('dkim=pass header.d=altro.it')]).pass).toBe(false);
    expect(verdict([ours('dmarc=fail; spf=softfail')]).pass).toBe(false);
    expect(verdict(['mx.falso.it; dmarc=pass']).pass).toBe(false);
    expect(verdict([]).pass).toBe(false);
    // Only the first header of our provider counts: one added below by the sender is ignored.
    expect(verdict([ours('dmarc=fail'), ours('dmarc=pass')]).pass).toBe(false);
  });

  it('reads the ARC chain of Register.it: the receipt, under the delivery from the alias', () => {
    const regit = { authservId: 'scott*', source: 'arc' as const, intakeDomain: 'synfonia.it' };
    // As Register.it wrote them on a real test email (addresses replaced), the most recent first.
    const delivery = (n: number, server = 'scott17', srsDomain = 'esempio.it') =>
      `i=${n}; ${server}; spf=pass (${server}: domain of srs0=+7jpdsct=j7=${srsDomain}=noreply@synfonia.it designates 192.0.2.1 as permited sender) smtp.mailfrom=srs0=+7jpdsct=j7=${srsDomain}=noreply@synfonia.it; arc=pass`;
    const receipt = (
      n: number,
      result = 'pass',
      envelope = 'mario@esempio.it',
      server = 'scott17',
    ) =>
      `i=${n}; ${server}; spf=${result} (${server}: domain of ${envelope} designates 192.0.2.2 as permited sender) smtp.mailfrom=${envelope}; arc=none`;
    const arc = (lines: string[], from = 'mario@esempio.it') =>
      authVerdict({ authenticationResults: [], arcAuthenticationResults: lines }, regit, from);

    expect(arc([delivery(2), receipt(1)])).toEqual({ pass: true, by: 'spf', via: 'arc' });
    // Another server of the same provider, and a chain the sender started before (i=1 forged).
    expect(
      arc([delivery(3, 'scott4'), receipt(2, 'pass', 'mario@esempio.it', 'scott9'), receipt(1)])
        .pass,
    ).toBe(true);
    // SPF failed, or passed for another domain than the sender.
    expect(arc([delivery(2), receipt(1, 'softfail')]).pass).toBe(false);
    expect(arc([delivery(2), receipt(1)], 'capo@altra.it').pass).toBe(false);
    // Sent straight to the mailbox: no alias hop, so the set below is the sender's and not trusted.
    expect(arc([receipt(2, 'fail', 'truffa@altrove.it'), receipt(1)]).pass).toBe(false);
    expect(arc([receipt(1)]).pass).toBe(false);
    // The alias hop must name the domain of the receipt, at our domain.
    expect(arc([delivery(2, 'scott17', 'altrove.it'), receipt(1)]).pass).toBe(false);
    expect(
      arc([delivery(2).replaceAll('noreply@synfonia.it', 'noreply@altrove.it'), receipt(1)]).pass,
    ).toBe(false);
    // A server that is not the provider's, a repeated number, a broken set: not verified.
    expect(arc([delivery(2, 'mx.falso.it'), receipt(1)]).pass).toBe(false);
    expect(
      arc([delivery(2), receipt(1, 'pass', 'mario@esempio.it', 'scott17.falso.it')]).pass,
    ).toBe(false);
    expect(arc([delivery(2), receipt(2), receipt(1)]).pass).toBe(false);
    expect(arc([delivery(2), 'senza numero; scott17; spf=pass']).pass).toBe(false);
    expect(arc([]).pass).toBe(false);
  });

  it('never takes a verdict from where our provider does not write it (V2)', () => {
    const from = 'mario@esempio.it';
    const forged = 'scott1; dmarc=pass header.from=esempio.it';
    const chain = [
      'i=2; scott17; spf=pass smtp.mailfrom=srs0=a=j7=altrove.it=noreply@synfonia.it; arc=pass',
      'i=1; scott17; spf=pass smtp.mailfrom=truffa@altrove.it; arc=none',
    ];
    const headers = { authenticationResults: [forged], arcAuthenticationResults: chain };
    const settingsOf = (source: 'arc' | 'authentication-results') => ({
      authservId: 'scott*',
      source,
      intakeDomain: 'synfonia.it',
    });
    // Register.it writes only the chain: the other header is the sender's own.
    expect(authVerdict(headers, settingsOf('arc'), from).pass).toBe(false);
    expect(
      authVerdict({ ...headers, arcAuthenticationResults: [] }, settingsOf('arc'), from).pass,
    ).toBe(false);
    // And the other way round, for a provider that writes only Authentication-Results.
    const good = [
      'i=2; scott17; spf=pass smtp.mailfrom=srs0=a=j7=esempio.it=noreply@synfonia.it; arc=pass',
      'i=1; scott17; spf=pass smtp.mailfrom=mario@esempio.it; arc=none',
    ];
    const onlyArc = { authenticationResults: [], arcAuthenticationResults: good };
    expect(authVerdict(onlyArc, settingsOf('arc'), from).pass).toBe(true);
    expect(authVerdict(onlyArc, settingsOf('authentication-results'), from).pass).toBe(false);
  });

  it('refuses an alias hop our provider did not confirm (V2)', () => {
    const verdict = (delivery: string) =>
      authVerdict(
        {
          authenticationResults: [],
          arcAuthenticationResults: [
            `i=2; scott17; ${delivery}`,
            'i=1; scott1; dkim=pass header.d=esempio.it; spf=pass smtp.mailfrom=mario@esempio.it',
          ],
        },
        { authservId: 'scott*', source: 'arc', intakeDomain: 'synfonia.it' },
        'mario@esempio.it',
      ).pass;
    const envelope = 'smtp.mailfrom=srs0=a=j7=esempio.it=noreply@synfonia.it';
    expect(verdict(`spf=pass ${envelope}; arc=pass`)).toBe(true);
    // Sent straight to the mailbox with an envelope and a first set made up by the sender.
    expect(verdict(`spf=fail ${envelope}; arc=pass`)).toBe(false);
    expect(verdict(`spf=softfail ${envelope}`)).toBe(false);
    expect(verdict(`spf=pass ${envelope}; arc=fail`)).toBe(false);
  });

  it('never reads as a verdict what the sender put in an address (V2)', () => {
    const verdict = (line: string) =>
      authVerdict(plain([ours(line)]), settings, 'a@esempio.it').pass;
    expect(verdict('spf=pass smtp.mailfrom="x; dkim=pass header.d=esempio.it; y"@truffa.it')).toBe(
      false,
    );
    // Nor is such a header skipped, to read the one the sender wrote below it.
    const below = [ours('spf=pass smtp.mailfrom="x"@truffa.it'), ours('dmarc=pass')];
    expect(authVerdict(plain(below), settings, 'a@esempio.it').pass).toBe(false);
    // DMARC passed, but for the domain of another address of the email.
    expect(verdict('dmarc=pass header.from=truffa.it')).toBe(false);
    expect(verdict('dmarc=pass (p=none) header.from=esempio.it')).toBe(true);
  });

  it('matches the name of our servers, never more', () => {
    expect(isOurServer('scott17', 'scott*')).toBe(true);
    expect(isOurServer('SCOTT3', 'scott*')).toBe(true);
    expect(isOurServer('scott17.falso.it', 'scott*')).toBe(false);
    expect(isOurServer('xscott1', 'scott*')).toBe(false);
    expect(isOurServer('mx.provider.test', 'mx.provider.test')).toBe(true);
    expect(isOurServer('mxxprovider.test', 'mx.provider.test')).toBe(false);
    expect(srsOriginalDomain('srs0=ab=j7=esempio.it=mario@synfonia.it', 'synfonia.it')).toBe(
      'esempio.it',
    );
    expect(srsOriginalDomain('srs1=ab=x.it==ab=j7=esempio.it=m@synfonia.it', 'synfonia.it')).toBe(
      null,
    );
    expect(srsOriginalDomain('mario@esempio.it', 'synfonia.it')).toBe(null);
  });

  it('recognizes automatic emails', () => {
    const headers = (h: Record<string, string>) => (name: string) => h[name];
    expect(isAutomatic(headers({ 'auto-submitted': 'auto-replied' }))).toBe(true);
    expect(isAutomatic(headers({ 'auto-submitted': 'no' }))).toBe(false);
    expect(isAutomatic(headers({ precedence: 'bulk' }))).toBe(true);
    expect(isAutomatic(headers({ 'return-path': '<>' }))).toBe(true);
    expect(isAutomatic(headers({ 'list-id': 'present' }))).toBe(true);
    expect(isAutomatic(headers({ 'return-path': '<a@esempio.it>' }))).toBe(false);
  });

  it('turns on only with the address, the authserv-id and the IMAP server', () => {
    const base = { NODE_ENV: 'test', DATABASE_URL: 'postgresql://x', ...TEST_AUTH_ENV };
    expect(emailIntakeSettings(loadConfig(base))).toBeUndefined();
    expect(() => loadConfig({ ...base, EMAIL_INTAKE_ADDRESS: INTAKE })).toThrow(/EMAIL_INTAKE/);
    const on = emailIntakeSettings(
      loadConfig({
        ...base,
        EMAIL_INTAKE_ADDRESS: INTAKE,
        EMAIL_INTAKE_AUTHSERV_ID: AUTHSERV,
        IMAP_HOST: 'imap.provider.test',
        IMAP_USER: 'noreply@synfonia.test',
        IMAP_PASSWORD: 'x',
      }),
    );
    expect(on?.imap).toMatchObject({ host: 'imap.provider.test', port: 993 });
    // A pattern for the servers of the provider, never one that matches anybody.
    const imap = { IMAP_HOST: 'imap.provider.test', IMAP_USER: 'u', IMAP_PASSWORD: 'x' };
    const withId = (id: string) =>
      loadConfig({ ...base, ...imap, EMAIL_INTAKE_ADDRESS: INTAKE, EMAIL_INTAKE_AUTHSERV_ID: id });
    expect(emailIntakeSettings(withId('scott*'))).toMatchObject({
      authservId: 'scott*',
      authSource: 'arc',
    });
    expect(() => withId('*')).toThrow(/too broad/);
    expect(() => withId('s*.*')).toThrow(/too broad/);
    expect(() => withId('scott(1)')).toThrow(/EMAIL_INTAKE_AUTHSERV_ID/);
  });
});

/** A mailbox in memory: what is left, read and removed, with no server. */
class MemoryMailbox implements Mailbox {
  messages: Array<{ uid: number; raw: Buffer; seen: boolean }> = [];
  private next = 1;
  put(raw: string) {
    this.messages.push({ uid: this.next++, raw: Buffer.from(raw), seen: false });
  }
  session<T>(fn: Parameters<Mailbox['session']>[0]): Promise<T> {
    return fn({
      unseen: () =>
        Promise.resolve(
          this.messages.filter((m) => !m.seen).map((m) => ({ uid: m.uid, size: m.raw.length })),
        ),
      download: (uid) => Promise.resolve(this.messages.find((m) => m.uid === uid)!.raw),
      markSeen: (uid) => {
        this.messages.find((m) => m.uid === uid)!.seen = true;
        return Promise.resolve();
      },
      remove: (uid) => {
        this.messages = this.messages.filter((m) => m.uid !== uid);
        return Promise.resolve();
      },
    }) as Promise<T>;
  }
}

const PDF = Buffer.from('%PDF-1.4\n% fattura (dato di prova)\n%%EOF\n');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

type Part = { name: string; type: string; content: Buffer };
function email(o: {
  from: string;
  to?: string;
  subject?: string;
  id?: string;
  auth?: string | null;
  extra?: string[];
  parts?: Part[];
}): string {
  const boundary = 'b-1234';
  const headers = [
    ...(o.auth === null
      ? []
      : [
          `Authentication-Results: ${AUTHSERV}; ${o.auth ?? `dmarc=pass header.from=${o.from.split('@')[1]}`}`,
        ]),
    `From: Persona <${o.from}>`,
    `To: ${o.to ?? INTAKE}`,
    `Subject: ${o.subject ?? 'Documenti (dato di prova)'}`,
    `Message-ID: <${o.id ?? randomUUID()}@esempio.test>`,
    'Date: Sat, 12 Dec 2026 10:00:00 +0100',
    ...(o.extra ?? []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];
  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    'In allegato i documenti.',
    ...(o.parts ?? []).flatMap((p) => [
      `--${boundary}`,
      `Content-Type: ${p.type}; name="${p.name}"`,
      `Content-Disposition: attachment; filename="${p.name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      p.content.toString('base64'),
    ]),
    `--${boundary}--`,
    '',
  ];
  return [...headers, '', ...body].join('\r\n');
}

/** The answers these tests read, loosely: each route fills only its own fields. */
type Data = {
  id: string;
  imported: number;
  pending: Array<{ id: string; subject: string | null }>;
  items: Array<{ id: string; toSort: boolean }>;
};

describe.runIf(Boolean(DATABASE_URL))('upload by email (documenti@)', () => {
  const run = randomUUID().slice(0, 8).toLowerCase();
  const storage = new LocalStorageService(mkdtempSync(path.join(tmpdir(), 'email-intake-')));
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let intake: EmailIntakeService;
  const box = new MemoryMailbox();
  const sender = new SimulatedEmailSender();
  const org = { one: '', two: '' };
  const people = { single: '', multi: '', admin: '' };
  const address = (who: string) => `${who}-${run}@esempio.test`;

  const call = async (
    method: 'GET' | 'POST',
    url: string,
    orgId: string,
    userId: string,
    role: UserRole,
    payload?: object,
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: authHeaders(orgId, userId, role),
      ...(payload ? { payload } : {}),
    });
    return { status: res.statusCode, body: res.json<{ data: Data; error?: { code: string } }>() };
  };
  const round = () => readMailbox(box, intake, sender);

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.one = (
      await tenants.createTenant({
        name: `Azienda email uno ${run} (dato di prova)`,
        module: 'artisan',
      })
    ).id;
    org.two = (
      await tenants.createTenant({
        name: `Azienda email due ${run} (dato di prova)`,
        module: 'generic',
      })
    ).id;
    await prisma.tenant.update({
      where: { id: org.one },
      data: { enabledFeatures: ['trade_licenses'] },
    });
    people.single = (
      await users.createUser(org.one, { email: address('single'), role: 'ADMIN' })
    ).id;
    people.multi = (await users.createUser(org.one, { email: address('multi'), role: 'ADMIN' })).id;
    await prisma.membership.create({
      data: { userId: people.multi, orgId: org.two, role: 'ADMIN' },
    });

    const documents = new CompanyDocumentService(prisma, {
      storage,
      retryFailedOcr: false,
      ocrService: { processDocument: () => Promise.reject(new Error('no OCR in this test')) },
    });
    intake = new EmailIntakeService(prisma, {
      documents,
      principals: createPrismaPrincipalResolver(prisma),
      storage,
      settings: {
        address: INTAKE,
        authservId: AUTHSERV,
        authSource: 'authentication-results',
        appUrl: 'https://sinfonia.test/app',
      },
    });
    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3049',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-email-intake',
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
      storage,
      documentService: documents,
      emailIntake: intake,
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
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('puts the files of a verified person in «Da smistare» and answers once', async () => {
    const id = `uno-${run}`;
    const raw = email({
      from: address('single'),
      id,
      subject: 'Fattura di dicembre (dato di prova)',
      parts: [
        { name: 'fattura.pdf', type: 'application/pdf', content: PDF },
        { name: 'foto.png', type: 'image/png', content: PNG },
        {
          name: 'programma.exe',
          type: 'application/octet-stream',
          content: Buffer.from('MZ\x90\x00 not a document'),
        },
      ],
    });
    box.put(raw);
    expect(await round()).toMatchObject({ read: 1, imported: 1 });
    expect(box.messages).toHaveLength(0);
    const docs = await prisma.companyDocument.findMany({
      where: { orgId: org.one, source: 'email' },
      orderBy: { createdAt: 'asc' },
    });
    expect(docs).toHaveLength(2);
    expect(
      docs.every((d) => d.sortedAt === null && d.emailIntakeId && d.uploadedBy === people.single),
    ).toBe(true);
    const reply = sender.lastTo(address('single'))!;
    expect(reply.subject).toContain('Fattura di dicembre');
    expect(reply.text).toMatch(/Abbiamo messo 2 file nell’archivio di Azienda email uno/);
    expect(reply.text).toMatch(/programma\.exe: Formato non ammesso/);
    const row = await prisma.emailIntake.findFirstOrThrow({ where: { userId: people.single } });
    expect(row).toMatchObject({ status: 'IMPORTED', imported: 2, orgId: org.one });

    // The same email again (same Message-ID): ignored, deleted, no second answer.
    const sent = sender.sent.length;
    box.put(raw);
    expect(await round()).toMatchObject({ read: 1, imported: 0 });
    expect(sender.sent.length).toBe(sent);
    expect(box.messages).toHaveLength(0);
  });

  it('never answers unverified, unknown or automatic senders, and leaves mail not for it', async () => {
    const sent = sender.sent.length;
    const start = new Date(Date.now() - 1000);
    const pdf = [{ name: 'a.pdf', type: 'application/pdf', content: PDF }];
    box.put(email({ from: address('single'), auth: 'dmarc=fail; spf=fail', parts: pdf }));
    box.put(
      email({
        from: address('single'),
        auth: null,
        extra: [`Authentication-Results: mx.falso.test; dmarc=pass`],
        parts: pdf,
      }),
    );
    box.put(email({ from: `nessuno-${run}@esempio.test`, parts: pdf }));
    box.put(
      email({ from: address('single'), extra: ['Auto-Submitted: auto-replied'], parts: pdf }),
    );
    box.put(email({ from: address('single'), to: 'noreply@synfonia.test', parts: pdf }));
    expect(await round()).toMatchObject({ read: 5, rejected: 4, imported: 0 });
    expect(sender.sent.length).toBe(sent);
    // The bounce for noreply stays in the mailbox, read.
    expect(box.messages.map((m) => m.seen)).toEqual([true]);
    box.messages = [];
    // Refused before the sender is recognized: no person linked, nothing trusted of the sender.
    const reasons = await prisma.emailIntake.findMany({
      where: { status: 'REJECTED', createdAt: { gte: start } },
      select: { reason: true, userId: true },
    });
    expect(reasons.map((r) => r.reason).sort()).toEqual([
      'automatica',
      'mittente non verificato',
      'mittente non verificato',
      'mittente sconosciuto',
    ]);
    expect(reasons.every((r) => r.userId === null)).toBe(true);
    expect(await prisma.companyDocument.count({ where: { orgId: org.one, source: 'email' } })).toBe(
      2,
    );
  });

  it('accepts the ARC chain of the provider, and refuses it when sent straight to the mailbox', async () => {
    const domain = 'esempio.test';
    const delivery = `ARC-Authentication-Results: i=2; ${AUTHSERV}; spf=pass smtp.mailfrom=srs0=ab=j7=${domain}=noreply@synfonia.test; arc=pass`;
    const receipt = `ARC-Authentication-Results: i=1; ${AUTHSERV}; spf=pass smtp.mailfrom=single-${run}@${domain}; arc=none`;
    const pdf = [{ name: 'arc.pdf', type: 'application/pdf', content: PDF }];
    const before = await prisma.companyDocument.count({
      where: { orgId: org.one, source: 'email' },
    });
    const start = new Date();
    box.put(email({ from: address('single'), auth: null, extra: [delivery, receipt], parts: pdf }));
    box.put(email({ from: address('single'), auth: null, extra: [receipt], parts: pdf }));
    // V2: a header our provider never writes, and an email that names two senders.
    box.put(email({ from: address('single'), extra: [receipt], parts: pdf }));
    box.put(
      email({
        from: address('single'),
        auth: null,
        extra: [delivery, receipt, `From: Altra <altra@${domain}>`],
        parts: pdf,
      }),
    );
    const arc = new EmailIntakeService(prisma, {
      documents: new CompanyDocumentService(prisma, {
        storage,
        retryFailedOcr: false,
        ocrService: { processDocument: () => Promise.reject(new Error('no OCR in this test')) },
      }),
      principals: createPrismaPrincipalResolver(prisma),
      storage,
      settings: { address: INTAKE, authservId: AUTHSERV, authSource: 'arc' },
    });
    expect(await readMailbox(box, arc, sender)).toMatchObject({
      read: 4,
      imported: 1,
      rejected: 3,
    });
    expect(await prisma.companyDocument.count({ where: { orgId: org.one, source: 'email' } })).toBe(
      before + 1,
    );
    await prisma.companyDocument.updateMany({
      // Sorted here, so the test of «Da smistare» below finds only its own two files.
      where: { orgId: org.one, source: 'email', createdAt: { gte: start } },
      data: { sortedAt: new Date() },
    });
  });

  it('lets a person in several organizations choose one from the dashboard', async () => {
    box.put(
      email({
        from: address('multi'),
        subject: 'Visura (dato di prova)',
        parts: [{ name: 'visura.pdf', type: 'application/pdf', content: PDF }],
      }),
    );
    box.put(
      email({
        from: address('multi'),
        parts: [{ name: 'altro.pdf', type: 'application/pdf', content: PDF }],
      }),
    );
    expect(await round()).toMatchObject({ read: 2, pending: 2 });
    expect(sender.lastTo(address('multi'))!.text).toMatch(/Fai parte di più organizzazioni/);

    const info = await call('GET', '/email-intake', org.two, people.multi, 'ADMIN');
    expect(info.body.data.pending).toHaveLength(2);
    const [second, first] = info.body.data.pending as Array<{ id: string; subject: string | null }>;
    expect(first.subject).toBe('Visura (dato di prova)');
    // Another person never sees nor takes them.
    expect(
      (await call('GET', '/email-intake', org.one, people.single, 'ADMIN')).body.data.pending,
    ).toEqual([]);
    expect(
      (await call('POST', `/email-intake/${first.id}/claim`, org.one, people.single, 'ADMIN'))
        .status,
    ).toBe(404);

    // A1: who may not upload there is refused before anything changes; the files stay waiting.
    const reader = await prisma.orgRole.create({
      data: {
        orgId: org.two,
        name: 'Solo lettura (dato di prova)',
        baseRole: 'ADMIN',
        permissions: ['document.read:tenant'],
      },
    });
    const limit = (customRoleId: string | null) =>
      prisma.membership.update({
        where: { userId_orgId: { userId: people.multi, orgId: org.two } },
        data: { customRoleId },
      });
    await limit(reader.id);
    expect(
      (await call('POST', `/email-intake/${first.id}/claim`, org.two, people.multi, 'ADMIN'))
        .status,
    ).toBe(403);
    expect((await prisma.emailIntake.findUniqueOrThrow({ where: { id: first.id } })).status).toBe(
      'PENDING_ORG',
    );
    await limit(null);

    const claimed = await call(
      'POST',
      `/email-intake/${first.id}/claim`,
      org.two,
      people.multi,
      'ADMIN',
    );
    expect(claimed.status).toBe(200);
    expect(claimed.body.data.imported).toBe(1);
    expect(await prisma.companyDocument.count({ where: { orgId: org.two, source: 'email' } })).toBe(
      1,
    );
    expect(
      (await call('POST', `/email-intake/${first.id}/claim`, org.two, people.multi, 'ADMIN'))
        .status,
    ).toBe(404);

    expect(
      (await call('POST', `/email-intake/${second.id}/discard`, org.two, people.multi, 'ADMIN'))
        .status,
    ).toBe(200);
    expect((await prisma.emailIntake.findUniqueOrThrow({ where: { id: second.id } })).status).toBe(
      'DISCARDED',
    );

    // One left waiting too long: its files are deleted.
    box.put(
      email({
        from: address('multi'),
        parts: [{ name: 'vecchio.pdf', type: 'application/pdf', content: PDF }],
      }),
    );
    await round();
    const old = await prisma.emailIntake.findFirstOrThrow({
      where: { userId: people.multi, status: 'PENDING_ORG' },
    });
    await prisma.emailIntake.update({
      where: { id: old.id },
      data: { createdAt: new Date(Date.now() - 8 * 86_400_000) },
    });
    expect(await intake.expire()).toBe(1);
    const expired = await prisma.emailIntake.findUniqueOrThrow({ where: { id: old.id } });
    expect(expired.status).toBe('EXPIRED');
    expect(expired.pendingFiles).toEqual([]);
  });

  it('puts a file of «Da smistare» in a practice, in an entry, or leaves it in the archive', async () => {
    const list = await call('GET', '/documents?toSort=true', org.one, people.single, 'ADMIN');
    expect(list.status).toBe(200);
    const [a, b] = list.body.data.items as Array<{ id: string; toSort: boolean }>;
    expect(list.body.data.items).toHaveLength(2);
    expect(a.toSort).toBe(true);

    const practice = await prisma.practice.create({
      data: {
        tenantId: org.one,
        userId: people.single,
        payload: { schemaVersion: 2, name: 'Rimborso (dato di prova)' },
      },
    });
    const toPractice = await call(
      'POST',
      `/documents/${a.id}/sort`,
      org.one,
      people.single,
      'ADMIN',
      {
        kind: 'practice',
        practiceId: practice.id,
      },
    );
    expect(toPractice.status).toBe(200);
    expect(toPractice.body.data).toMatchObject({ toSort: false, practice: { id: practice.id } });
    expect(
      (
        await call('POST', `/documents/${a.id}/sort`, org.one, people.single, 'ADMIN', {
          kind: 'archive',
        })
      ).status,
    ).toBe(409);

    const record = await call(
      'POST',
      '/sector/trade_licenses/records',
      org.one,
      people.single,
      'ADMIN',
      {
        kind: 'license',
        data: {
          holder: 'Mario (dato di prova)',
          licenseType: 'plant_protection',
          issuedOn: '2026-01-10',
          expiresOn: '2031-01-10',
        },
      },
    );
    expect(record.status, JSON.stringify(record.body)).toBe(201);
    const toRecord = await call(
      'POST',
      `/documents/${b.id}/sort`,
      org.one,
      people.single,
      'ADMIN',
      {
        kind: 'record',
        feature: 'trade_licenses',
        recordId: record.body.data.id,
      },
    );
    expect(toRecord.status, JSON.stringify(toRecord.body)).toBe(200);
    const attachments = await prisma.sectorRecordAttachment.findMany({
      where: { recordId: record.body.data.id },
    });
    expect(attachments).toHaveLength(1);
    expect(
      (await call('GET', '/documents?toSort=true', org.one, people.single, 'ADMIN')).body.data
        .items,
    ).toEqual([]);

    // A file not from an email is never «da smistare».
    const other = await prisma.companyDocument.create({
      data: {
        orgId: org.one,
        title: 'Caricato a mano (dato di prova)',
        category: 'other',
        source: 'dashboard',
      },
    });
    expect(
      (
        await call('POST', `/documents/${other.id}/sort`, org.one, people.single, 'ADMIN', {
          kind: 'archive',
        })
      ).status,
    ).toBe(409);
  });
});
