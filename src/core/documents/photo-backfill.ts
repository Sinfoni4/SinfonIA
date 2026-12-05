/**
 * Fase 5F-1: reads the metadata of the photos already in the archive, which entered before the
 * reading at upload. It only reads the files: they are never changed, and a version already read
 * is left as it is. A missing file is counted and skipped.
 */
import { Prisma } from '@prisma/client';

import { readImageMeta } from '../../shared/exif.js';

import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaLike } from '../../data/types/prisma.js';

export type PhotoBackfillReport = {
  /** Photo versions without metadata found. */
  found: number;
  /** Versions whose metadata were written (0 with `dryRun`). */
  written: number;
  withExif: number;
  withPosition: number;
  missingFiles: number;
};

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const BATCH = 100;

export async function backfillPhotoMetadata(
  db: PrismaLike,
  storage: Pick<StorageService, 'read'>,
  options: { orgId?: string; dryRun?: boolean } = {},
): Promise<PhotoBackfillReport> {
  const report: PhotoBackfillReport = {
    found: 0,
    written: 0,
    withExif: 0,
    withPosition: 0,
    missingFiles: 0,
  };
  let after: string | undefined;
  for (;;) {
    const rows = await db.companyDocumentVersion.findMany({
      where: {
        imageMeta: { equals: Prisma.DbNull },
        mimeType: { in: IMAGE_TYPES },
        ...(options.orgId ? { orgId: options.orgId } : {}),
        ...(after ? { id: { gt: after } } : {}),
      },
      select: { id: true, orgId: true, storagePath: true, mimeType: true },
      orderBy: { id: 'asc' },
      take: BATCH,
    });
    if (rows.length === 0) break;
    after = rows[rows.length - 1].id;
    for (const row of rows) {
      report.found += 1;
      let content: Buffer;
      try {
        content = await storage.read(row.orgId, row.storagePath);
      } catch {
        report.missingFiles += 1;
        continue;
      }
      const meta = readImageMeta(content, row.mimeType);
      if (!meta) continue;
      if (meta.hasExif) report.withExif += 1;
      if (meta.gps) report.withPosition += 1;
      if (options.dryRun) continue;
      // Only if still unread: a version read meanwhile keeps what it has.
      const done = await db.companyDocumentVersion.updateMany({
        where: { id: row.id, imageMeta: { equals: Prisma.DbNull } },
        data: { imageMeta: meta },
      });
      report.written += done.count;
    }
  }
  return report;
}
