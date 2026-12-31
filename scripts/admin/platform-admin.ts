/**
 * The owner of the platform («Titolare»), set and recovered only from this script on the server
 * (A3-1, docs/consolidamento/A3_PIANO.md); the technicians are named by the owner in the console.
 * Every change goes to the platform audit log and takes effect at the next request of the console
 * (the role is read from the database every time).
 *
 * Usage:
 *   npx tsx scripts/admin/platform-admin.ts --list
 *   npx tsx scripts/admin/platform-admin.ts --owner persona@example.it
 *   npx tsx scripts/admin/platform-admin.ts --owner persona@example.it --replace
 *   npx tsx scripts/admin/platform-admin.ts --reset-factor persona@example.it
 * Env: DATABASE_URL.
 *
 * --replace is the recovery: who was the owner loses the role and every open session.
 * --reset-factor is for who lost both the phone and the recovery codes (A3-2): the authenticator
 * app is set up again at the next login, which still takes the code sent to that address.
 * An account that does not exist is created; to enter it takes the code sent to that address.
 */
import 'dotenv/config';

import { z } from 'zod';

import { SecondFactorService } from '../../src/core/identity/second-factor.service.js';
import {
  listPlatformStaff,
  setPlatformOwner,
} from '../../src/core/platform/platform-staff.service.js';
import { createPrismaClient } from '../../src/data/db/prisma.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const owner = arg('owner');
  const reset = arg('reset-factor');
  if (!owner && !reset && !process.argv.includes('--list')) {
    throw new Error('Nothing to do: --list, --owner <email> [--replace] or --reset-factor <email>');
  }
  const prisma = createPrismaClient(url);
  try {
    if (owner) {
      const done = await setPlatformOwner(prisma, z.string().email().parse(owner), {
        replace: process.argv.includes('--replace'),
      });
      if (done.replaced) console.log(`${done.replaced}: no longer the owner`);
      console.log(`${done.email}: ${done.changed ? 'now the owner' : 'nothing to change'}`);
    }
    if (reset) {
      const address = z.string().email().parse(reset).toLowerCase();
      const person = (await listPlatformStaff(prisma)).find(
        (p) => p.email.toLowerCase() === address,
      );
      if (!person) throw new Error('No role in the console for that address');
      await new SecondFactorService(prisma, null).reset(person.userId, null, 'script');
      console.log(`${person.email}: sets the authenticator app up again at the next login`);
    }
    const staff = await listPlatformStaff(prisma);
    console.log(`Platform console (${staff.length}):`);
    for (const p of staff) {
      const note =
        p.inOrganization && p.staff === 'TECHNICIAN' ? ' (in an organization: refused)' : '';
      const app = p.factorActive ? '' : ' (authenticator app not active)';
      console.log(`  ${p.staff.toLowerCase()}  ${p.email}${app}${note}`);
    }
    if (!staff.some((p) => p.staff === 'OWNER')) console.log('Warning: no owner yet.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(`Not done: ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exitCode = 1;
});
