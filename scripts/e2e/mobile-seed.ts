/**
 * The data of the browser tests of SinfonIA Mobile (M11-2): an invented farm and an invented
 * workshop with every module of their sector on, the administrator of both and a colleague of the
 * farm who is a simple member. Started by Playwright before the
 * tests (web/e2e/mobile-setup.ts); never on staging. The accounts are repeated in
 * web/e2e/mobile/helpers.ts.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { encryptSecret } from '../../src/core/identity/totp.js';
import { createPrismaClient } from '../../src/data/db/prisma.js';
import { TenantRepository } from '../../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../../src/data/repositories/user.repository.js';
import { SECTOR_FEATURES } from '../../src/modules/sector-features.js';

const ADMIN = 'e2e.telefono@sinfonia.test';
const MEMBER = 'e2e.telefono.socio@sinfonia.test';
/** SPE F8b: photographs a label in the dashboard (web/e2e/label.spec.ts). */
const GROWER = 'e2e.etichette@sinfonia.test';
/** V3: a person at work, and who changes their access meanwhile (web/e2e/mobile/changes.spec.ts). */
const BOSS = 'e2e.turno.capo@sinfonia.test';
const WORKER = 'e2e.turno@sinfonia.test';
/** The console (web/e2e/console.spec.ts). */
const PLATFORM = 'e2e.piattaforma@sinfonia.test';
const TECHNICIAN = 'e2e.tecnico@sinfonia.test';
const SHIFT = 'Azienda Turno E2E (dato di prova)';
const SHOP = 'Bottega Turno E2E (dato di prova)';
const FARM = 'Azienda Telefono E2E (dato di prova)';

function databaseUrl(): string {
  const url =
    process.env.DATABASE_URL ??
    /^DATABASE_URL="?([^"\r\n]+)/m.exec(readFileSync('.env.test', 'utf8'))?.[1];
  if (!url) throw new Error('DATABASE_URL missing');
  if (/staging/i.test(url)) throw new Error('The end-to-end tests never run on staging');
  return url;
}

const prisma = createPrismaClient(databaseUrl());

/** Every module of the sector, and a colour chosen by the administrator: contrast is checked too. */
async function turnOn(id: string, module: string): Promise<void> {
  const all = SECTOR_FEATURES.filter(
    (f) => f.ready && (f.modules as readonly string[]).includes(module),
  ).map((f) => f.id);
  await prisma.tenant.update({
    where: { id },
    data: { availableFeatures: all, enabledFeatures: all, miniAppBackground: '#1f4d3a' },
  });
}

try {
  // A3-1: the account of the console (scripts/e2e/server.ts) is the owner of the test platform, so
  // the browser tests see both parts of it. There is one owner: the last one of a test goes.
  await prisma.user.updateMany({
    where: { platformRole: 'PLATFORM_OWNER', email: { not: PLATFORM } },
    data: { platformRole: 'NONE' },
  });
  await prisma.user.updateMany({
    where: { email: PLATFORM },
    data: { platformRole: 'PLATFORM_OWNER' },
  });
  // A3-2: their authenticator app is on, with an invented secret that web/e2e/helpers.ts knows; the
  // technician has none yet, and sets it up in the test.
  const owner = await prisma.user.findFirst({ where: { email: PLATFORM }, select: { id: true } });
  if (owner) {
    const secretEncrypted = encryptSecret(Buffer.alloc(20, 9), Buffer.alloc(32, 7), owner.id);
    await prisma.platformSecondFactor.deleteMany({ where: { userId: owner.id } });
    await prisma.platformSecondFactor.create({
      data: { userId: owner.id, secretEncrypted, confirmedAt: new Date() },
    });
  }
  const { id: technician } = await prisma.user.upsert({
    where: {
      id:
        (await prisma.user.findFirst({ where: { email: TECHNICIAN }, select: { id: true } }))?.id ??
        randomUUID(),
    },
    create: { email: TECHNICIAN, platformRole: 'PLATFORM_ADMIN' },
    update: { status: 'ACTIVE', platformRole: 'PLATFORM_ADMIN' },
    select: { id: true },
  });
  await prisma.platformSecondFactor.deleteMany({ where: { userId: technician } });
  // At most 5 codes per email and hour: a new run starts without those of the previous ones.
  await prisma.authChallenge.deleteMany({
    where: { email: { in: [ADMIN, MEMBER, GROWER, BOSS, WORKER, TECHNICIAN] } },
  });
  if (!(await prisma.user.findFirst({ where: { email: ADMIN }, select: { id: true } }))) {
    const users = new UserRepository(prisma);
    const farm = await new TenantRepository(prisma).createTenant({
      name: FARM,
      module: 'agri',
    });
    await users.createUser(farm.id, { email: ADMIN, role: 'ADMIN' });
    await users.createUser(farm.id, { email: MEMBER, role: 'MEMBER' });
    await turnOn(farm.id, 'agri');
    console.log('Dati di prova della web app creati (Azienda Telefono E2E).');
  }
  const grown = await prisma.tenant.findFirstOrThrow({
    where: { name: FARM },
    select: { id: true },
  });
  if (!(await prisma.user.findFirst({ where: { email: GROWER }, select: { id: true } }))) {
    await new UserRepository(prisma).createUser(grown.id, { email: GROWER, role: 'ADMIN' });
  }
  // V4: without what the previous runs left. The same photo is archived once, and a full list hides
  // the deadline a test looks for.
  await prisma.companyDocument.deleteMany({ where: { orgId: grown.id } });
  await prisma.complianceDeadline.deleteMany({ where: { tenantId: grown.id } });
  await prisma.tenant.update({
    where: { id: grown.id },
    data: { miniAppFeatures: ['field_book'] },
  });
  await prisma.perceptionSettings.upsert({
    where: { orgId: grown.id },
    create: { orgId: grown.id, enabled: true },
    update: { enabled: true },
  });
  const product = { orgId: grown.id, name: 'Rametto E2E (dato di prova)' };
  if (!(await prisma.plantProduct.findFirst({ where: product, select: { id: true } }))) {
    await prisma.plantProduct.create({
      data: { ...product, registrationNumber: '000001', kind: 'FITOSANITARIO' },
    });
  }
  const workshop = 'Officina Telefono E2E (dato di prova)';
  if (!(await prisma.tenant.findFirst({ where: { name: workshop }, select: { id: true } }))) {
    const admin = await prisma.user.findFirstOrThrow({
      where: { email: ADMIN },
      select: { id: true },
    });
    const org = await new TenantRepository(prisma).createTenant({
      name: workshop,
      module: 'artisan',
    });
    await prisma.membership.create({
      data: { userId: admin.id, orgId: org.id, role: 'ADMIN', status: 'ACTIVE' },
    });
    await turnOn(org.id, 'artisan');
  }
  // V3: an organization of their own, whose modules and roles change during the tests.
  if (!(await prisma.user.findFirst({ where: { email: BOSS }, select: { id: true } }))) {
    const users = new UserRepository(prisma);
    const tenants = new TenantRepository(prisma);
    const shift = await tenants.createTenant({ name: SHIFT, module: 'agri' });
    await users.createUser(shift.id, { email: BOSS, role: 'ADMIN' });
    const worker = await users.createUser(shift.id, { email: WORKER, role: 'OPERATOR' });
    const shop = await tenants.createTenant({ name: SHOP, module: 'agri' });
    await prisma.membership.create({
      data: { userId: worker.id, orgId: shop.id, role: 'OPERATOR', status: 'ACTIVE' },
    });
    await turnOn(shop.id, 'agri');
  }
  // As at the start, also after a run that stopped half way.
  const shift = await prisma.tenant.findFirstOrThrow({
    where: { name: SHIFT },
    select: { id: true },
  });
  await turnOn(shift.id, 'agri');
  await prisma.membership.updateMany({
    where: { orgId: shift.id, user: { email: WORKER } },
    data: { role: 'OPERATOR', status: 'ACTIVE', customRoleId: null },
  });
} finally {
  await prisma.$disconnect();
}
