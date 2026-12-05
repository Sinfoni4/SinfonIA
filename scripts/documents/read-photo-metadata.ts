/**
 * Fase 5F-1: reads the metadata (date taken, position, device, software) of the photos that
 * entered the archive before the reading at upload. The files are never changed; versions already
 * read are left as they are. Prints counts only, never names or positions.
 *
 * Usage:
 *   npx tsx scripts/documents/read-photo-metadata.ts [--org <uuid>] [--dry-run]
 * Env: the configuration of the server (DATABASE_URL, STORAGE_DRIVER, STORAGE_LOCAL_DIR or S3_*):
 * the files are read from the same storage the server uses.
 */
import 'dotenv/config';

import { loadConfig } from '../../src/config/config.js';
import { backfillPhotoMetadata } from '../../src/core/documents/photo-backfill.js';
import { createPrismaClient } from '../../src/data/db/prisma.js';
import { createStorageService } from '../../src/data/storage/storage.factory.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const orgId = arg('org');
  if (orgId && !/^[0-9a-f-]{36}$/i.test(orgId)) throw new Error('--org: an organization id');
  const dryRun = process.argv.includes('--dry-run');
  // The same configuration and storage as the server: never a default folder of its own.
  const config = loadConfig();
  const storage = createStorageService(config);
  const prisma = createPrismaClient(config.DATABASE_URL);
  try {
    const report = await backfillPhotoMetadata(prisma, storage, { orgId, dryRun });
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
