/**
 * SPE F3a (decision 2a): the shadow comparison of the excise invoices uploaded before it was on.
 * Each one is read again once from the PDF in the company's archive, only when the PDF has its
 * text: no OCR, nothing sent outside the server. Prints counts only.
 *
 * Env: DATABASE_URL, STORAGE_DIR (default STORAGE_LOCAL_DIR, then .runtime/storage, as the
 * application). Only the local storage. `--again`: also the invoices already compared;
 * `--org <id>`: one organization only.
 * Usage: npm run spe:shadow-backfill
 */
import 'dotenv/config';

import path from 'node:path';

import { DocumentWorker } from '../../src/ai/ocr/document-worker.js';
import { backfillShadow } from '../../src/core/excise/perception/shadow.js';
import { createPrismaClient } from '../../src/data/db/prisma.js';
import { LocalStorageService } from '../../src/data/storage/storage.service.js';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  if ((process.env.STORAGE_DRIVER ?? 'local') !== 'local') {
    throw new Error('Only the local storage is supported (STORAGE_DRIVER=local)');
  }
  const storageDir = path.resolve(
    process.env.STORAGE_DIR ?? process.env.STORAGE_LOCAL_DIR ?? '.runtime/storage',
  );
  const i = process.argv.indexOf('--org');
  const orgArg = i >= 0 ? process.argv[i + 1] : undefined;
  if (orgArg !== undefined && !/^[0-9a-f-]{36}$/i.test(orgArg))
    throw new Error('--org needs an id');
  const db = createPrismaClient(url);
  const worker = new DocumentWorker();
  try {
    const counts = await backfillShadow(db, new LocalStorageService(storageDir), worker, {
      again: process.argv.includes('--again'),
      ...(orgArg ? { orgId: orgArg } : {}),
    });
    console.log(
      `Fatture ${counts.invoices}: confrontate ${counts.compared}, già confrontate ${counts.alreadyCompared}, ` +
        `senza PDF nell'archivio ${counts.noFile}, scansioni saltate ${counts.scanned}, errori ${counts.failed}`,
    );
  } finally {
    await worker.terminate();
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.name : 'error');
  process.exit(1);
});
