import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';

import { visibleDocs } from './food-lots.service.js';
import {
  documentOf,
  FoodSafetyError,
  requireFoodSafety,
  type FoodSafetyActor,
} from './food-safety.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 7C-3b-2 (AGR-07): photos (or PDFs) of the archive attached to a reading. They are only
 * added, never changed nor removed (trigger): at most 5 per reading, within 7 days of the measure,
 * never on a voided reading. Who recorded the reading adds them, and who manages HACCP (or a
 * delegation with UPDATE). Of a photo only the shooting date is shown, never its position.
 */

export const MAX_READING_PHOTOS = 5;
/** As the readings recorded late (PHOTO_DAYS of food-readings.service). */
export const PHOTO_DAYS = 7;

export type ReadingPhoto = {
  id: string;
  /** Null title: a document this person may not see («documento riservato»). */
  document: { id: string; title: string | null };
  mimeType: string | null;
  /** When the camera took it (as it wrote it), when the file says so. */
  takenAt: string | null;
  notes: string | null;
  createdAt: string;
};

const isPhotoOrPdf = (mime: string | null | undefined) =>
  Boolean(mime && (mime.startsWith('image/') || mime === 'application/pdf'));

export async function addReadingPhotos(
  db: PrismaClient,
  actor: FoodSafetyActor,
  readingId: string,
  input: { documentIds: string[]; notes?: string | null },
  now = new Date(),
): Promise<{ added: number }> {
  await requireFoodSafety(db, actor.orgId);
  const wanted = [...new Set(input.documentIds ?? [])];
  if (wanted.length === 0) throw new FoodSafetyError('Scegli almeno una foto');
  const notes = (input.notes ?? '').trim() || null;
  if (notes && notes.length > 500) throw new FoodSafetyError('Note: al massimo 500 caratteri');
  return withTransaction(db, async (tx) => {
    const reading = await tx.foodReading.findFirst({
      where: { id: readingId, orgId: actor.orgId },
      include: { photos: { select: { documentId: true } } },
    });
    if (!reading) {
      throw new FoodSafetyError('Rilevazione non trovata', 404, 'FOOD_SAFETY_NOT_FOUND');
    }
    const own = reading.recordedBy === actor.userId && !reading.actorOrgId && !actor.actorOrgId;
    if (!actor.canManage && !own) {
      throw new FoodSafetyError(
        'Aggiungono foto a una rilevazione chi l’ha registrata e chi gestisce l’HACCP',
        403,
        'FOOD_SAFETY_FORBIDDEN',
      );
    }
    if (reading.voidedAt) throw new FoodSafetyError('La rilevazione è annullata', 409);
    if (now.getTime() - reading.measuredAt.getTime() > PHOTO_DAYS * 86_400_000) {
      throw new FoodSafetyError(
        `Le foto si aggiungono entro ${PHOTO_DAYS} giorni dalla misura`,
        409,
      );
    }
    const present = new Set(reading.photos.map((p) => p.documentId));
    const fresh = wanted.filter((id) => !present.has(id));
    if (present.size + fresh.length > MAX_READING_PHOTOS) {
      throw new FoodSafetyError(`Al massimo ${MAX_READING_PHOTOS} foto per rilevazione`, 409);
    }
    for (const id of fresh) {
      await documentOf(tx, actor, id);
      const version = await tx.companyDocumentVersion.findFirst({
        where: { documentId: id },
        orderBy: { version: 'desc' },
        select: { mimeType: true },
      });
      if (!isPhotoOrPdf(version?.mimeType)) {
        throw new FoodSafetyError('Si allegano solo foto o PDF');
      }
      await tx.foodReadingPhoto.create({
        data: {
          orgId: actor.orgId,
          readingId: reading.id,
          documentId: id,
          notes,
          addedBy: actor.userId,
          actorOrgId: actor.actorOrgId ?? null,
        },
      });
    }
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'food_safety.reading.photos_added',
      payload: {
        readingId: reading.id,
        count: fresh.length,
        ...(actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {}),
      },
    });
    return { added: fresh.length };
  });
}

/** The photos of some readings, by reading; reserved documents without their title. */
export async function photosOfReadings(
  db: PrismaLike,
  actor: FoodSafetyActor,
  readingIds: string[],
): Promise<Map<string, ReadingPhoto[]>> {
  const out = new Map<string, ReadingPhoto[]>();
  if (readingIds.length === 0) return out;
  const rows = await db.foodReadingPhoto.findMany({
    where: { orgId: actor.orgId, readingId: { in: readingIds } },
    orderBy: { createdAt: 'asc' },
    include: {
      document: {
        select: {
          id: true,
          title: true,
          currentVersion: true,
          versions: { select: { version: true, mimeType: true, imageMeta: true } },
        },
      },
    },
  });
  const seen = await visibleDocs(
    db,
    actor,
    rows.map((r) => r.documentId),
  );
  for (const r of rows) {
    const visible = seen.has(r.documentId);
    const version = r.document.versions.find((v) => v.version === r.document.currentVersion);
    const meta = (version?.imageMeta ?? null) as { takenAt?: unknown } | null;
    const list = out.get(r.readingId) ?? [];
    list.push({
      id: r.id,
      document: { id: r.documentId, title: visible ? r.document.title : null },
      mimeType: visible ? (version?.mimeType ?? null) : null,
      takenAt: visible && typeof meta?.takenAt === 'string' ? meta.takenAt : null,
      notes: r.notes,
      createdAt: r.createdAt.toISOString(),
    });
    out.set(r.readingId, list);
  }
  return out;
}
