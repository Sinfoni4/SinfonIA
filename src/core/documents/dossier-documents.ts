import { documentWhere, type DocumentReach } from '../land/land-tenure.js';

import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * What the dossiers that leave SinfonIA share (the reporting dossier of a grant application, Fase
 * 7A-2b; the waste dossier, Fase 7B-3): the documents they cite, numbered D1, D2… in order of
 * first use, only those the person may see; names safe inside a ZIP; the time of creation.
 */

const it = (d: string) => d.split('-').reverse().join('/');

export const italianDateTime = (d: Date) => {
  const [day = '', time = ''] = d
    .toLocaleString('sv-SE', { timeZone: 'Europe/Rome', hour12: false })
    .split(' ');
  return `${it(day)} ${time.slice(0, 5)}`;
};

/** A name that is safe inside a ZIP on every system: no folders, no reserved characters. */
export function safeName(name: string): string {
  const cleaned = [...name]
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'file' : cleaned;
}

export async function citedDocuments(
  db: PrismaLike,
  actor: { orgId: string; documents: DocumentReach },
  uses: Array<{ id: string | null; where: string }>,
) {
  const order: string[] = [];
  const whereOf = new Map<string, Set<string>>();
  for (const u of uses) {
    if (!u.id) continue;
    if (!whereOf.has(u.id)) {
      order.push(u.id);
      whereOf.set(u.id, new Set());
    }
    whereOf.get(u.id)?.add(u.where);
  }
  const filter = documentWhere(actor.documents);
  const docs =
    order.length > 0 && filter
      ? await db.companyDocument.findMany({
          where: { ...filter, orgId: actor.orgId, id: { in: order } },
          select: { id: true, title: true, currentVersion: true, archivedAt: true },
        })
      : [];
  const seen = new Map(docs.map((d) => [d.id, d]));
  const files =
    docs.length > 0
      ? await db.companyDocumentVersion.findMany({
          where: { orgId: actor.orgId, documentId: { in: docs.map((d) => d.id) } },
          select: {
            documentId: true,
            version: true,
            fileName: true,
            mimeType: true,
            fileSize: true,
            contentHash: true,
            storagePath: true,
          },
        })
      : [];
  const fileOf = new Map(
    files
      .filter((f) => seen.get(f.documentId)?.currentVersion === f.version)
      .map((f) => [f.documentId, f]),
  );
  const visible = order.filter((id) => seen.has(id));
  const listed = visible.map((id, i) => {
    const d = seen.get(id);
    return {
      ref: `D${i + 1}`,
      documentId: id,
      title: `${d?.title ?? ''}${d?.archivedAt ? ' (archiviato)' : ''}`,
      where: whereOf.get(id) ?? new Set<string>(),
      file: fileOf.get(id) ?? null,
    };
  });
  const refOf = new Map<string, string>(listed.map((l) => [l.documentId, l.ref]));
  return {
    listed,
    reserved: order.length - visible.length,
    /** «D3», or «documento riservato» for one the person may not see. */
    label: (id: string | null) => (id ? (refOf.get(id) ?? 'documento riservato') : ''),
  };
}
