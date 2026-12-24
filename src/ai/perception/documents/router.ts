import { PdfOcrError, type PdfOcr } from '../../ocr/mistral-ocr.js';

import { readEInvoices, type EInvoice } from './e-invoice.js';
import { isP7m } from './p7m.js';
import { EInvoiceError } from './xml-tree.js';

import type { PdfExtractor } from '../../ocr/document-worker.js';
import type { TextExtractionResult } from '../../ocr/text-extraction.js';
import type { READ_ENGINES, READ_PATHS } from '../drafts/contracts.js';
import type { PhotoCode } from '../vision/codes.js';
import type { PhotoReader } from '../vision/photo-reader.js';
import type { PerceptionMediaKind, PerceptionMode } from '@prisma/client';

/**
 * SPE F2a: the read router. For each file of a job it picks one way of reading it and says why
 * (ADR-007: the reason is always kept, in `perception_read`); a way not available yet is a reason
 * too, never a silent error.
 * - PDF with a text layer (at least 200 characters, as the excise invoices today): its text, page
 *   by page, read on the server.
 * - Scanned PDF or photo: Mistral OCR (EU) when the job runs `cloud_eu` and the organization did
 *   not turn cloud OCR off; otherwise, or when Mistral still fails after its retries, Tesseract on
 *   the server. `local_only` (staging, ADR-008) never sends a file out.
 *   Its codes (barcodes, QR, DataMatrix) are always read on the server (SPE F6a).
 * - XML of an e-invoice, also in a .p7m envelope: its fields, on the server (SPE F4). The signature
 *   is not verified.
 * - Audio never gets here: it is read when it arrives and not stored (SPE F5b, audio/voice.ts).
 * The text read is returned to the caller and never logged.
 */

export type ReadPath = (typeof READ_PATHS)[number];
export type ReadEngine = (typeof READ_ENGINES)[number] | 'none';

export type MediaToRead = {
  kind: PerceptionMediaKind;
  mimeType: string;
  content: Buffer;
};

export type RouterContext = {
  mode: PerceptionMode;
  /** The organization allows cloud OCR (perception_settings.ocr). */
  orgCloudOcr: boolean;
};

export type ImageKind = 'jpeg' | 'png' | 'webp';

export type RouterReaders = {
  pdf: PdfExtractor;
  /** Null when the server has no cloud OCR (PERCEPTION_CLOUD_OCR off). */
  mistral: PdfOcr | null;
  tesseract: {
    extract(content: Buffer, kind: 'pdf' | ImageKind): Promise<TextExtractionResult>;
  };
  /** SPE F6a: the barcodes, QR and DataMatrix on a photo; without it they are not looked for. */
  photos?: Pick<PhotoReader, 'codes'>;
  model?: string;
  clock?: () => number;
};

export type MediaRead = {
  path: ReadPath;
  readBy: ReadEngine;
  reason: string;
  /** Pages read (for a photo, 1). */
  pages: number;
  durationMs: number;
  model: string | null;
  /** The text of each page; empty when the file could not be read. */
  pageTexts: string[];
  /** SPE F4: the invoices of an XML file, field by field. */
  invoices?: EInvoice[];
  /** SPE F6a: the codes on a photo, always read on the server. */
  codes?: PhotoCode[];
  /** False when there is no reader for this kind of file, or an XML is not an invoice we read. */
  available: boolean;
  /** Pages billed by the cloud provider, for OCR_PAGES. */
  cloudPages: number;
};

/** A real invoice has hundreds of characters of text; a scan has none or a few stray ones. */
export const MIN_TEXT_CHARS = 200;

const IMAGE_KINDS: Record<string, ImageKind> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Why cloud OCR was not used, or null when it may be. */
function cloudBlocked(ctx: RouterContext, readers: RouterReaders): string | null {
  if (ctx.mode === 'LOCAL_ONLY') return 'mode=local_only';
  if (ctx.mode === 'SELF_HOSTED') return 'mode=self_hosted;sidecar_not_available';
  if (!readers.mistral) return 'cloud_ocr_unavailable_server';
  if (!ctx.orgCloudOcr) return 'cloud_ocr_disabled_org';
  return null;
}

function ocrFailure(err: unknown): string {
  if (!(err instanceof PdfOcrError)) throw err;
  return err.status ? `mistral_failed=http_${err.status}` : 'mistral_failed=no_answer';
}

const unavailable = (path: ReadPath, reason: string): Omit<MediaRead, 'durationMs'> => ({
  path,
  readBy: 'none',
  reason,
  pages: 0,
  model: null,
  pageTexts: [],
  available: false,
  cloudPages: 0,
});

async function readScan(
  media: MediaToRead,
  path: 'pdf_image' | 'photo',
  prefix: string[],
  ctx: RouterContext,
  readers: RouterReaders,
): Promise<Omit<MediaRead, 'durationMs'>> {
  const why = [...prefix];
  const blocked = cloudBlocked(ctx, readers);
  if (blocked) {
    why.push(blocked);
  } else {
    try {
      const ocr = await readers.mistral!.read(
        media.content,
        path === 'photo' ? media.mimeType : undefined,
      );
      return {
        path,
        readBy: 'mistral_ocr',
        reason: [...why, 'mode=cloud_eu'].join(';'),
        pages: ocr.pages.length,
        model: readers.model ?? null,
        pageTexts: ocr.pages,
        available: true,
        cloudPages: ocr.pagesProcessed,
      };
    } catch (err: unknown) {
      // Mistral down or refusing after its retries: read on the server rather than not at all.
      why.push(ocrFailure(err), 'fallback=tesseract');
    }
  }
  const kind = path === 'photo' ? IMAGE_KINDS[media.mimeType] : 'pdf';
  if (!kind) return unavailable(path, [...why, `image_type_not_supported`].join(';'));
  const local = await readers.tesseract.extract(media.content, kind);
  // A layer of 30–199 characters: the server extractor keeps it as text instead of reading pixels.
  const asText = local.source === 'pdf_text';
  return {
    path,
    readBy: asText ? 'text' : 'tesseract',
    reason: [...why, ...(asText ? ['short_text_layer_kept'] : [])].join(';'),
    pages: local.ocrPages ?? local.pages,
    model: null,
    pageTexts: local.pageTexts?.length ? local.pageTexts : [local.text],
    available: true,
    cloudPages: 0,
  };
}

/** The codes on a photo; not reading them is a reason, and never stops the reading of the text. */
async function withCodes(
  read: Omit<MediaRead, 'durationMs'>,
  content: Buffer,
  photos: RouterReaders['photos'],
): Promise<Omit<MediaRead, 'durationMs'>> {
  if (!photos) return read;
  const codes = await photos.codes(content).catch(() => null);
  return {
    ...read,
    reason: `${read.reason};codes=${codes ? codes.length : 'failed'}`,
    ...(codes?.length ? { codes } : {}),
  };
}

function readXml(content: Buffer): Omit<MediaRead, 'durationMs'> {
  try {
    const invoices = readEInvoices(content);
    return {
      path: 'xml',
      readBy: 'xml',
      reason: isP7m(content) ? 'e_invoice;p7m_signature_not_verified' : 'e_invoice',
      pages: invoices.length,
      model: null,
      pageTexts: invoices.map((i) => i.text.join('\n')),
      invoices,
      available: true,
      cloudPages: 0,
    };
  } catch (err: unknown) {
    if (err instanceof EInvoiceError) return unavailable('xml', err.code);
    throw err;
  }
}

export async function readMedia(
  media: MediaToRead,
  ctx: RouterContext,
  readers: RouterReaders,
): Promise<MediaRead> {
  const clock = readers.clock ?? Date.now;
  const started = clock();
  let read: Omit<MediaRead, 'durationMs'>;
  switch (media.kind) {
    case 'PDF': {
      // maxPages 0: a scan is not rendered here; the OCR below reads it.
      const layer = await readers.pdf.extract(media.content, {
        maxPages: 0,
        minTextChars: MIN_TEXT_CHARS,
      });
      read =
        layer.text !== null
          ? {
              path: 'pdf_text',
              readBy: 'text',
              reason: `text_layer>=${MIN_TEXT_CHARS}`,
              pages: layer.totalPages,
              model: null,
              pageTexts: layer.pageTexts ?? [layer.text],
              available: true,
              cloudPages: 0,
            }
          : await readScan(media, 'pdf_image', [`text_layer<${MIN_TEXT_CHARS}`], ctx, readers);
      break;
    }
    case 'IMAGE':
      read = await withCodes(
        await readScan(media, 'photo', [], ctx, readers),
        media.content,
        readers.photos,
      );
      break;
    case 'XML':
      read = readXml(media.content);
      break;
    case 'AUDIO':
      read = unavailable('audio', 'audio_read_on_arrival');
      break;
  }
  return { ...read, durationMs: Math.max(0, Math.round(clock() - started)) };
}
