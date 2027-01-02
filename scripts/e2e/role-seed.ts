/**
 * A4-1: gives the person of web/e2e/roles.spec.ts one of the roles of that test, in an invented
 * farm with every module on. Started by the test before each role, so the person logs in once: the
 * server reads the role again at every request. Never on staging.
 *
 * Usage: node --import tsx scripts/e2e/role-seed.ts <role>
 */
import { readFileSync } from 'node:fs';

import {
  ROLE_PERMISSIONS,
  serializeCustomPermissions,
  type CustomPermissions,
} from '../../src/core/authz/permissions.js';
import { ROLE_TEMPLATES } from '../../src/core/authz/role-templates.js';
import { PracticeApplicationService } from '../../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../../src/data/db/prisma.js';
import { TenantRepository } from '../../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../../src/data/repositories/user.repository.js';
import { SECTOR_FEATURES } from '../../src/modules/sector-features.js';

import type { UserRole } from '@prisma/client';

const PERSON = 'e2e.ruoli@sinfonia.test';
const COLLEAGUE = 'e2e.ruoli.collega@sinfonia.test';
const ORG = 'Azienda Ruoli E2E (dato di prova)';

const template = (id: string) => {
  const t = ROLE_TEMPLATES.find((x) => x.id === id)!;
  return { baseRole: t.baseRole, permissions: t.permissions };
};

/** The names are repeated in web/e2e/roles.spec.ts. */
const ROLES: Record<string, { baseRole: UserRole; permissions: CustomPermissions | null }> = {
  amministratore: { baseRole: 'ADMIN', permissions: null },
  operatore: { baseRole: 'OPERATOR', permissions: null },
  collaboratore: { baseRole: 'MEMBER', permissions: null },
  agronomo: template('agronomist'),
  revisore: template('reviewer'),
  auditor: template('auditor'),
  'sola lettura': template('read_only'),
  'ufficio amministrativo': template('admin_office'),
  'operatore di reparto': template('department_operator'),
  lettore: template('reader'),
  direttore: template('director'),
  'socio lavoratore': template('worker_member'),
  'socio non lavoratore': template('other_member'),
  consulente: template('official'),
  sportello: template('help_desk'),
  segreteria: template('secretariat'),
  'solo un modulo': {
    baseRole: 'OPERATOR',
    permissions: { 'food_safety.read': 'tenant', 'food_safety.manage': 'tenant' },
  },
  'solo le proprie cose': {
    baseRole: 'OPERATOR',
    permissions: Object.fromEntries(
      Object.keys(ROLE_PERMISSIONS.OPERATOR).map((p) => [p, 'own']),
    ) as CustomPermissions,
  },
  'pratiche senza documenti': {
    baseRole: 'OPERATOR',
    permissions: { 'practice.read': 'tenant', 'practice.create': 'own', 'practice.comment': 'own' },
  },
  'solo la gestione': {
    baseRole: 'ADMIN',
    permissions: { 'organization.manage': 'tenant', 'members.read': 'tenant' },
  },
};

const url =
  process.env.DATABASE_URL ??
  /^DATABASE_URL="?([^"\r\n]+)/m.exec(readFileSync('.env.test', 'utf8'))?.[1];
if (!url) throw new Error('DATABASE_URL missing');
if (/staging/i.test(url)) throw new Error('The end-to-end tests never run on staging');
const role = ROLES[process.argv[2] ?? ''];
if (!role) throw new Error(`Ruolo non previsto: ${process.argv[2]}`);

const prisma = createPrismaClient(url);
try {
  await prisma.authChallenge.deleteMany({ where: { email: PERSON } });
  let org = await prisma.tenant.findFirst({ where: { name: ORG }, select: { id: true } });
  if (!org) {
    org = await new TenantRepository(prisma).createTenant({ name: ORG, module: 'agri' });
    const users = new UserRepository(prisma);
    const person = await users.createUser(org.id, { email: PERSON, role: 'ADMIN' });
    const colleague = await users.createUser(org.id, { email: COLLEAGUE, role: 'ADMIN' });
    const practices = new PracticeApplicationService(prisma);
    for (const [user, name] of [
      [colleague, 'Pratica del collega'],
      [person, 'Pratica propria'],
    ] as const)
      await practices.createPractice({ tenantId: org.id, userId: user.id, name });
    const all = SECTOR_FEATURES.filter(
      (f) => f.ready && (f.modules as readonly string[]).includes('agri'),
    ).map((f) => f.id);
    await prisma.tenant.update({
      where: { id: org.id },
      data: { availableFeatures: all, enabledFeatures: all, miniAppFeatures: all },
    });
  }
  const permissions = role.permissions ? serializeCustomPermissions(role.permissions) : null;
  const name = `E2E ${process.argv[2]}`;
  const custom = permissions
    ? await prisma.orgRole.upsert({
        where: { orgId_name: { orgId: org.id, name } },
        create: { orgId: org.id, name, baseRole: role.baseRole, permissions },
        update: { baseRole: role.baseRole, permissions },
        select: { id: true },
      })
    : null;
  await prisma.membership.updateMany({
    where: { orgId: org.id, user: { email: PERSON } },
    data: { role: role.baseRole, customRoleId: custom?.id ?? null },
  });
} finally {
  await prisma.$disconnect();
}
