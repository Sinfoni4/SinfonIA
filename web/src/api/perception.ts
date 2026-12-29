import { allows, type Me } from './client';

/**
 * SPE F8b: reading the photos of a label (docs/perception/phases/F8.md). The photos are checked one
 * by one, read together in the background, and the reading is reviewed by the person; the form of
 * the module registers it. Nothing is written in a register from here.
 */

export type PerceptionChannel = 'web' | 'tma';

export type PhotoAdvice = {
  width: number;
  height: number;
  ok: boolean;
  issues: Array<{ code: string; message: string }>;
};

export type ReadingJob = {
  id: string;
  status: 'queued' | 'processing' | 'read' | 'failed' | 'expired';
  draftId: string | null;
};

export type ReadingEvidence = {
  mediaId: string;
  text?: string;
  box?: { x: number; y: number; width: number; height: number };
};

export type ReadingField = {
  value: string | null;
  source: string;
  evidence: ReadingEvidence[];
  resolution?: { status: 'matched' | 'ambiguous' | 'not_found'; ref?: string };
};

export type ReadingDraft = {
  id: string;
  status: string;
  version: number;
  data: Record<string, ReadingField | undefined>;
  checks: Array<{ code: string; severity: 'BLOCKING' | 'WARNING'; message: string }>;
  clarifications: Array<{
    id: string;
    field: string;
    question: string;
    options: string[];
    answeredAt: string | null;
  }>;
  /** In the order they were sent. */
  photos: Array<{ id: string; available: boolean }>;
};

export const LABEL_SCHEMA = 'agriculture.product_label.v1';
export const MAX_LABEL_PHOTOS = 4;

/** What a label says, in the order it is shown; `required`: said also when it was not read. */
export const LABEL_FIELDS = [
  { name: 'product', label: 'Prodotto', required: true, editable: true },
  { name: 'registrationNumber', label: 'Numero di registrazione', required: true, editable: true },
  { name: 'holder', label: 'Titolare', required: false, editable: false },
  { name: 'activeSubstances', label: 'Sostanze attive', required: false, editable: false },
  { name: 'lot', label: 'Lotto', required: false, editable: true },
  { name: 'expiresOn', label: 'Scadenza del prodotto', required: false, editable: true },
] as const;

/** The reading of labels is on for the organization, and the person may send files. */
export const canReadLabels = (me: Me): boolean =>
  me.current.perception === true && allows(me, 'document.create') && allows(me, 'document.read');

export const openQuestions = (draft: ReadingDraft) =>
  draft.clarifications.filter((c) => c.answeredAt === null);

/** The value as people read it: a date as dd/mm/yyyy. */
export const readingText = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('/') : value;

/** The same types the server reads: with these, an iPhone converts its HEIC photos by itself. */
export const PHOTO_TYPES = 'image/jpeg,image/png,image/webp';
const MAX_BYTES = 10 * 1024 * 1024;
/** Enough for the small print of a label, and light for a phone in a field. */
const LONG_SIDE = 3200;

/**
 * A photo the server can read. One too heavy, or of another format such as HEIC, is redrawn as a
 * JPEG where the browser can open it; null when it cannot: the person is asked for a JPEG.
 */
export async function readablePhoto(file: File): Promise<File | null> {
  if (PHOTO_TYPES.split(',').includes(file.type) && file.size <= MAX_BYTES) return file;
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.9),
    );
    if (!blob || blob.size > MAX_BYTES) return null;
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' });
  } catch {
    return null;
  }
}
