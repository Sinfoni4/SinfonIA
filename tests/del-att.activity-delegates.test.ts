/**
 * Fase DEL-ATT: the activity of a company names the people who acted through a delegation it
 * gave, with the delegated organization. Data in this file are «dato di prova».
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { listAuditEvents } from '../src/core/audit/audit-view.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';

import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe.runIf(Boolean(DATABASE_URL))('delegates in the activity of a company (DEL-ATT)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  const org: Record<string, string> = {};
  const user: Record<string, string> = {};

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    for (const key of ['azienda', 'caa', 'studio']) {
      org[key] = (await tenants.createTenant({ name: `${key} prova ${run}` })).id;
    }
    await prisma.tenant.update({ where: { id: org.caa }, data: { type: 'CAA' } });
    const make = async (key: string, orgId: string, email: string) => {
      user[key] = (
        await users.createUser(orgId, { email: `${email}-${run}@delatt.local`, role: 'OPERATOR' })
      ).id;
    };
    await make('titolare', org.azienda, 'titolare');
    await make('operatore', org.caa, 'operatore');
    await make('ex', org.caa, 'ex');
    await make('consulente', org.studio, 'consulente');
    await make('estraneo', org.studio, 'estraneo');
    const until = new Date(Date.now() + 30 * 86_400_000);
    const caaGrant = await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.azienda,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { pac: true },
        operations: ['READ'],
        validUntil: until,
        beneficiaries: { create: [{ userId: user.operatore, status: 'ACTIVE' }] },
      },
    });
    // A delegation revoked since: what was done through it stays named.
    await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.azienda,
        granteeType: 'ORGANIZATION',
        granteeOrgId: org.caa,
        scope: { pac: true },
        operations: ['READ'],
        validUntil: until,
        status: 'REVOKED',
        revokedAt: new Date(),
        beneficiaries: { create: [{ userId: user.ex, status: 'ACTIVE' }] },
      },
    });
    await prisma.accessGrant.create({
      data: {
        grantorOrgId: org.azienda,
        granteeType: 'USER',
        granteeUserId: user.consulente,
        scope: { pac: true },
        operations: ['READ'],
        validUntil: until,
      },
    });
    const event = (userId: string, action: string) =>
      prisma.auditLog.create({
        data: {
          tenantId: org.azienda,
          userId,
          eventType: 'DELEGATED_ACCESS',
          payload: { grantId: caaGrant.id, action },
        },
      });
    await event(user.titolare, 'titolare');
    await event(user.operatore, 'operatore');
    await event(user.ex, 'ex');
    await event(user.consulente, 'consulente');
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('names members, delegated people and named people of a delegated organization', async () => {
    const page = await listAuditEvents(prisma, { tenantId: org.azienda, page: 1, limit: 50 });
    const by = new Map(page.items.map((e) => [e.details.action, e.actor]));
    expect(by.get('titolare')).toEqual({
      userId: user.titolare,
      email: `titolare-${run}@delatt.local`,
    });
    expect(by.get('operatore')).toEqual({
      userId: user.operatore,
      email: `operatore-${run}@delatt.local`,
      delegate: { organization: `caa prova ${run}` },
    });
    expect(by.get('ex')).toEqual({
      userId: user.ex,
      email: `ex-${run}@delatt.local`,
      delegate: { organization: `caa prova ${run}` },
    });
    expect(by.get('consulente')).toEqual({
      userId: user.consulente,
      email: `consulente-${run}@delatt.local`,
      delegate: { organization: null },
    });
    // A person neither member nor delegate cannot be in the log at all: the database refuses it.
    await expect(
      prisma.auditLog.create({
        data: { tenantId: org.azienda, userId: user.estraneo, eventType: 'X', payload: {} },
      }),
    ).rejects.toThrow('does not belong to tenant');
  });

  it('names nobody in the activity of another organization', async () => {
    const page = await listAuditEvents(prisma, { tenantId: org.caa, page: 1, limit: 50 });
    expect(JSON.stringify(page)).not.toContain('delegate');
  });
});
