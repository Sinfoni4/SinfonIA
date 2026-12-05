/**
 * Fase 5F-1: reads the metadata (date taken, position, device, software) of the photos that
 * entered the archive before the reading at upload. The files are never changed; versions already
 * read are left as they are. Prints counts only, never names or positions.
 *
 * Usage:
 *   npx tsx scripts/documents/read-photo-metadata.ts [--org <uuid>] [--dry-run]
 * Env: DATABASE_URL and the storage settings of the application (as the server reads them).
 */
import 'dotenv/config';

import { backfillPhotoMetadata } from '../../src/core/documents/photo-backfill.js';
import { createPrismaClient } from '../../src/data/db/prisma.js';
import { defaultStorageService } from '../../src/data/storage/storage.service.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const orgId = arg('org');
  if (orgId && !/^[0-9a-f-]{36}$/i.test(orgId)) throw new Error('--org: an organization id');
  const dryRun = process.argv.includes('--dry-run');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL missing');
  const prisma = createPrismaClient(url);
  try {
    const report = await backfillPhotoMetadata(prisma, defaultStorageService, { orgId, dryRun });
    console.log(
      `${dryRun ? '[prova] ' : ''}foto senza metadati letti: ${report.found}; ` +
        `scritte: ${report.written}; con EXIF: ${report.withExif}; ` +
        `con posizione: ${report.withPosition}; file mancanti: ${report.missingFiles}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
