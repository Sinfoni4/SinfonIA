/**
 * Fase 5E-1: the delivery package of a CAP campaign for the delegate (a CAA). The dossier and the
 * files of the documents the delegation covers, in a ZIP with a manifest; approved by an
 * administrator of the company; the first download by an approved person of the delegate is the
 * receipt, a proof for «consegnata»; withdrawn before that.
 */
import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../src/config/config.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, testPrincipals } from './helpers/auth.js';
import { unzip } from './helpers/unzip.js';

import type { StorageService } from '../src/data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

type Package = {
  id: string;
  state: string;
  recipient: string;
  files: number;
  reserved: number;
  byDelegation: boolean;
  preparedBy: string | null;
  receivedAt: string | null;
};

type Manifest = {
  recipient: string;
  dossier: { path: string; sha256: string };
  documents: Array<{ ref: string; title: string; path: string | null; sha256: string | null }>;
  reservedDocuments: number;
};

describe.runIf(Boolean(DATABASE_URL))('delivery packages of CAP campaigns (Fase 5E-1)', () => {
  const run = randomUUID().slice(0, 8).toUpperCase();
  // A year no published rule of other tests reaches: the campaign has nothing that blocks.
  const YEAR = 2091;
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  const org = { farm: '', caa: '' };
  const people = { admin: '', operator: '', member: '', delegate: '', outsider: '' };
  const docs = { open: '', admins: '' };
  const content = {
    open: Buffer.from(`Registro dei trattamenti ${run} (dato dimostrativo)`),
    admins: Buffer.from(`Contratto riservato ${run}`),
  };
  let grantId = '';
  let campaign = '';

  const files = new Map<string, Buffer>();
  const storage: StorageService = {
    save: (tenantId, fileName, data) => {
      const storagePath = `${tenantId}/${randomUUID()}-${fileName}`;
      files.set(storagePath, Buffer.from(data));
      return Promise.resolve({ storagePath, fileSize: data.length });
    },
    read: (_tenantId, storagePath) => {
      const found = files.get(storagePath);
      return found ? Promise.resolve(found) : Promise.reject(new Error('missing file'));
    },
    delete: (_tenantId, storagePath) => {
      files.delete(storagePath);
      return Promise.resolve();
    },
  };

  const as = (who: keyof typeof people) => {
    const of = {
      admin: [org.farm, 'ADMIN'],
      operator: [org.farm, 'OPERATOR'],
      member: [org.farm, 'MEMBER'],
      delegate: [org.caa, 'OPERATOR'],
      outsider: [org.caa, 'OPERATOR'],
    } as const;
    const [o, role] = of[who];
    return authHeaders(o, people[who], role);
  };
  const call = (
    method: 'GET' | 'POST',
    url: string,
    headers: Record<string, string>,
    payload: object = {},
  ) => app.inject({ method, url, headers, ...(method === 'POST' ? { payload } : {}) });
  const own = (path = '') => `/pac/campaigns/${campaign}/packages${path}`;
  const viaGrant = (path = '') => `/grants/${grantId}/pac/campaigns/${campaign}/packages${path}`;
  const list = async (url: string, headers: Record<string, string>) =>
    (await call('GET', url, headers)).json<{ data: Package[] }>().data;
  const prepare = async (headers: Record<string, string>, url = own()) =>
    call('POST', url, headers, url === own() ? { grantId } : {});

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    org.farm = (
      await tenants.createTenant({ name: `Azienda pacchetto ${run}`, module: 'agri' })
    ).id;
    org.caa = (await tenants.createTenant({ name: `CAA pacchetto ${run}`, module: 'generic' })).id;
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { enabledFeatures: ['land', 'pac_campaign'] },
    });
    const user = async (orgId: string, name: string, role: 'ADMIN' | 'OPERATOR' | 'MEMBER') =>
      (await users.createUser(orgId, { email: `${name}-${run}@pac5e1.local`, role })).id;
    people.admin = await user(org.farm, 'admin', 'ADMIN');
    people.operator = await user(org.farm, 'operator', 'OPERATOR');
    people.member = await user(org.farm, 'member', 'MEMBER');
    people.delegate = await user(org.caa, 'delegate', 'OPERATOR');
    people.outsider = await user(org.caa, 'outsider', 'OPERATOR');

    const document = async (title: string, visibility: 'ORGANIZATION' | 'ADMINS', data: Buffer) => {
      const saved = await storage.save(org.farm, `${title}.pdf`, data);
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
          fileSize: data.length,
          storagePath: saved.storagePath,
          contentHash: createHash('sha256').update(data).digest('hex'),
        },
      });
      return d.id;
    };
    docs.open = await document(`Registro ${run}`, 'ORGANIZATION', content.open);
    docs.admins = await document(`Contratto ${run}`, 'ADMINS', content.admins);

    const grant = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.farm,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { types: ['practices', 'pac', 'documents'] },
        operations: ['READ', 'UPDATE', 'EXPORT'],
        validUntil: new Date(Date.now() + 60 * 86_400_000),
      },
    });
    grantId = grant.id;
    await prisma.accessGrantBeneficiary.create({
      data: { grantId, userId: people.delegate, status: 'ACTIVE' },
    });

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3030',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-pac-5e1',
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
    // A control cites both documents: the dossier lists them.
    const inspection = await call('POST', `/pac/campaigns/${campaign}/inspections`, as('admin'), {
      inspectedOn: '2026-11-25',
      body: 'Organismo pagatore (dato dimostrativo)',
      kind: 'ON_SITE',
      documentIds: [docs.open, docs.admins],
    });
    expect(inspection.statusCode).toBe(201);
  });

  afterAll(async () => {
    await app?.close();
    // The organizations stay: the activity log they wrote is immutable.
    await prisma?.$disconnect();
  });

  it('offers the delegations that cover the campaigns, to the company only', async () => {
    const res = await call('GET', `/pac/campaigns/${campaign}/package-recipients`, as('admin'));
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: Array<{ grantId: string; name: string }> }>().data).toEqual([
      expect.objectContaining({ grantId, name: `CAA pacchetto ${run}` }),
    ]);
    expect((await prepare(as('admin'), own())).statusCode).toBe(201);
    // Not for a delegation that does not exist or is not of this company.
    const wrong = await call('POST', own(), as('admin'), { grantId: randomUUID() });
    expect(wrong.statusCode).toBe(409);
    expect((await call('POST', own(), as('admin'), {})).statusCode).toBe(400);
  });

  it('puts the dossier and only the documents the delegation covers in the ZIP, with a manifest', async () => {
    const [latest] = await list(own(), as('admin'));
    expect(latest).toMatchObject({
      state: 'PREPARED',
      recipient: `CAA pacchetto ${run}`,
      files: 1,
      reserved: 1,
      byDelegation: false,
    });
    const res = await call('GET', own(`/${latest.id}/download`), as('admin'));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/zip');
    const zipped = res.rawPayload;
    const sha = createHash('sha256').update(zipped).digest('hex');
    expect(res.headers['x-sha256']).toBe(sha);

    const entries = unzip(zipped);
    const names = entries.map((e) => e.name);
    expect(names.some((n) => n.endsWith('.pdf') && !n.startsWith('documenti/'))).toBe(true);
    expect(names).toContain('manifest.json');
    expect(names).toContain('INDICE.txt');
    const docFiles = entries.filter((e) => e.name.startsWith('documenti/'));
    expect(docFiles).toHaveLength(1);
    expect(docFiles[0].name).toBe(`documenti/D1 Registro ${run}.pdf`);
    expect(docFiles[0].content.equals(content.open)).toBe(true);
    // The confidential document never leaves: not even its title.
    expect(zipped.includes(Buffer.from(`Contratto ${run}`))).toBe(false);

    const manifest = JSON.parse(
      entries.find((e) => e.name === 'manifest.json')!.content.toString('utf8'),
    ) as Manifest;
    expect(manifest.recipient).toBe(`CAA pacchetto ${run}`);
    expect(manifest.reservedDocuments).toBe(1);
    expect(manifest.documents).toEqual([
      expect.objectContaining({
        ref: 'D1',
        title: `Registro ${run}`,
        path: `documenti/D1 Registro ${run}.pdf`,
        sha256: createHash('sha256').update(content.open).digest('hex'),
      }),
    ]);
    const dossier = entries.find((e) => e.name === manifest.dossier.path)!;
    expect(createHash('sha256').update(dossier.content).digest('hex')).toBe(
      manifest.dossier.sha256,
    );

    const recorded = await prisma.registerExport.findFirst({
      where: { orgId: org.farm, feature: 'pac_package', sha256: sha },
    });
    expect(recorded?.filters).toMatchObject({
      campaignId: campaign,
      packageId: latest.id,
      grantId,
    });
  });

  it('never gives the documents of the archive to who may not read them (A1)', async () => {
    const [latest] = await list(own(), as('admin'));
    const file = own(`/${latest.id}/download`);
    // A collaborator reads the campaigns, not the whole archive.
    expect((await call('GET', `/documents/${docs.open}`, as('member'))).statusCode).toBe(404);
    expect((await call('GET', file, as('member'))).statusCode).toBe(403);
    expect((await prepare(as('member'))).statusCode).toBe(403);
    // An operator does both, until a custom role leaves only the reading of the campaigns.
    expect((await call('GET', file, as('operator'))).statusCode).toBe(200);
    const role = await prisma.orgRole.create({
      data: {
        orgId: org.farm,
        name: `Solo campagne ${run}`,
        baseRole: 'OPERATOR',
        permissions: ['pac_campaign.read:tenant'],
      },
    });
    const limit = (customRoleId: string | null) =>
      prisma.membership.updateMany({ where: { userId: people.operator }, data: { customRoleId } });
    await limit(role.id);
    expect((await list(own(), as('operator'))).length).toBeGreaterThan(0);
    expect((await call('GET', file, as('operator'))).statusCode).toBe(403);
    expect((await prepare(as('operator'))).statusCode).toBe(403);
    await limit(null);
  });

  it('lets only an administrator approve, and the delegate download only what is approved', async () => {
    const [latest] = await list(own(), as('admin'));
    // Not approved yet: the delegate does not even see it.
    expect(await list(viaGrant(), as('delegate'))).toEqual([]);
    expect((await call('GET', viaGrant(`/${latest.id}/download`), as('delegate'))).statusCode).toBe(
      404,
    );
    expect((await call('POST', own(`/${latest.id}/approve`), as('operator'))).statusCode).toBe(403);
    const approved = await call('POST', own(`/${latest.id}/approve`), as('admin'));
    expect(approved.statusCode).toBe(200);
    expect((await call('POST', own(`/${latest.id}/approve`), as('admin'))).statusCode).toBe(409);
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: org.farm, eventType: 'PAC_PACKAGE_APPROVED' },
    });
    expect(audit?.payload).toMatchObject({ campaignId: campaign, packageId: latest.id });
  });

  it('records the first download by an approved person of the delegate as the receipt', async () => {
    const [latest] = await list(own(), as('admin'));
    // A person of the CAA the company did not approve gets nothing.
    expect((await call('GET', viaGrant(`/${latest.id}/download`), as('outsider'))).statusCode).toBe(
      404,
    );
    const got = await call('GET', viaGrant(`/${latest.id}/download`), as('delegate'));
    expect(got.statusCode).toBe(200);
    expect(unzip(got.rawPayload).map((e) => e.name)).toContain('manifest.json');
    const [seen] = await list(viaGrant(), as('delegate'));
    expect(seen).toMatchObject({ id: latest.id, state: 'RECEIVED', preparedBy: null });
    expect(seen.receivedAt).not.toBeNull();
    // Downloaded again: still the same receipt.
    expect((await call('GET', viaGrant(`/${latest.id}/download`), as('delegate'))).statusCode).toBe(
      200,
    );
    const receipts = await prisma.auditLog.findMany({
      where: { eventType: 'PAC_PACKAGE_RECEIVED', tenantId: { in: [org.farm, org.caa] } },
      select: { tenantId: true },
    });
    expect(receipts.map((r) => r.tenantId).sort()).toEqual([org.farm, org.caa].sort());
    // Received: it can no longer be withdrawn.
    expect((await call('POST', own(`/${latest.id}/withdraw`), as('admin'))).statusCode).toBe(409);
  });

  it('takes the receipt as the proof of the delivery', async () => {
    for (const to of ['COLLECTING', 'CHECKING', 'READY']) {
      expect(
        (await call('POST', `/pac/campaigns/${campaign}/state`, as('admin'), { to })).statusCode,
      ).toBe(200);
    }
    const [received] = await list(own(), as('admin'));
    // Only a received package of this campaign.
    const prepared = await prepare(as('admin'));
    const pending = prepared.json<{ data: { id: string } }>().data.id;
    expect(
      (
        await call('POST', `/pac/campaigns/${campaign}/state`, as('admin'), {
          to: 'DELIVERED',
          packageId: pending,
        })
      ).statusCode,
    ).toBe(400);
    const delivered = await call('POST', `/pac/campaigns/${campaign}/state`, as('admin'), {
      to: 'DELIVERED',
      packageId: received.id,
    });
    expect(delivered.statusCode).toBe(200);
    const detail = (await call('GET', `/pac/campaigns/${campaign}`, as('admin'))).json<{
      data: {
        state: string;
        deliveryPackage: { id: string; recipientName: string } | null;
        events: Array<{ toState: string; packageId: string | null }>;
      };
    }>().data;
    expect(detail.state).toBe('DELIVERED');
    expect(detail.deliveryPackage).toMatchObject({
      id: received.id,
      recipientName: `CAA pacchetto ${run}`,
    });
    expect(detail.events[0]).toMatchObject({ toState: 'DELIVERED', packageId: received.id });
  });

  it('lets the company withdraw a package not received yet, with a reason', async () => {
    const [pending] = await list(own(), as('admin'));
    expect(pending.state).toBe('PREPARED');
    expect((await call('POST', own(`/${pending.id}/withdraw`), as('member'))).statusCode).toBe(403);
    const withdrawn = await call('POST', own(`/${pending.id}/withdraw`), as('operator'), {
      reason: 'Manca un documento',
    });
    expect(withdrawn.statusCode).toBe(200);
    expect((await call('POST', own(`/${pending.id}/approve`), as('admin'))).statusCode).toBe(409);
    const [after] = await list(own(), as('admin'));
    expect(after).toMatchObject({ id: pending.id, state: 'WITHDRAWN' });
  });

  it('lets the delegate prepare one for itself with «esportare», and respects the exports switch', async () => {
    const mine = await prepare(as('delegate'), viaGrant());
    expect(mine.statusCode).toBe(201);
    const [latest] = await list(own(), as('admin'));
    expect(latest).toMatchObject({ state: 'PREPARED', byDelegation: true });
    await prisma.tenant.update({
      where: { id: org.farm },
      data: { disabledFeatures: ['exports'] },
    });
    try {
      expect((await prepare(as('admin'))).statusCode).toBe(403);
    } finally {
      await prisma.tenant.update({ where: { id: org.farm }, data: { disabledFeatures: [] } });
    }
  });
});
