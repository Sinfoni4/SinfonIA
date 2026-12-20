/**
 * SPE F3a: report of the shadow comparison of the excise invoices (counts only: no values, no
 * names). Decision 1a: an organization can move to SPE with no «SPE worse» on at least 20 invoices.
 *
 * Env: DATABASE_URL. Usage: npm run spe:shadow-report
 */
import 'dotenv/config';

import { shadowReport } from '../../src/core/excise/perception/shadow.js';
import { createPrismaClient } from '../../src/data/db/prisma.js';

const READY_AT = 20;

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = createPrismaClient(url);
  try {
    const report = await shadowReport(db);
    console.log('Esito per layout:');
    for (const r of report.byOutcome) {
      console.log(`  ${r.outcome.padEnd(11)} ${(r.layoutId ?? '-').padEnd(18)} ${r.count}`);
    }
    console.log('Per organizzazione (id):');
    for (const o of report.byOrganization) {
      const ready = o.total >= READY_AT && o.worse === 0 && o.failed === 0;
      console.log(
        `  ${o.orgId}  fatture ${o.total}, SPE peggio ${o.worse}, errori ${o.failed}${ready ? '  → pronta per il passaggio (con la tua approvazione)' : ''}`,
      );
    }
    console.log('Campi dove SPE legge peggio:');
    for (const f of report.worseFields) console.log(`  ${f.field}: ${f.count}`);
    if (report.byOutcome.length === 0) console.log('  nessun confronto registrato');
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
