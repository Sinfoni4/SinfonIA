import { PDFDocument } from 'pdf-lib';

import { ExciseError } from './excise-rates.js';

/**
 * Fase ART-A4b (ART-32): photos of a fuel invoice taken with the phone (Mini App) become one PDF,
 * a page per photo, and follow the road of the scanned invoices (OCR). The Mini App already turns
 * each photo upright and makes it smaller; here only JPEG and PNG are accepted, by their content.
 */

export const MAX_PHOTOS = 6;

const A4 = { width: 595.28, height: 841.89 };

const kindOf = (content: Buffer): 'jpg' | 'png' | null => {
  if (content.length > 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff) {
    return 'jpg';
  }
  if (
    content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  return null;
};

/** One PDF from the photos of an invoice: each on an A4 page, as large as it fits. */
export async function photosToPdf(photos: ReadonlyArray<{ content: Buffer }>): Promise<Buffer> {
  if (photos.length === 0 || photos.length > MAX_PHOTOS) {
    throw new ExciseError(`Da 1 a ${MAX_PHOTOS} foto della stessa fattura`, 'EXCISE_INVALID_FILE');
  }
  const pdf = await PDFDocument.create();
  pdf.setTitle('Fattura carburante (foto)');
  pdf.setProducer('SinfonIA');
  for (const photo of photos) {
    const kind = kindOf(photo.content);
    if (!kind) {
      throw new ExciseError('Le foto devono essere in JPEG o PNG', 'EXCISE_INVALID_FILE');
    }
    let image;
    try {
      image =
        kind === 'jpg' ? await pdf.embedJpg(photo.content) : await pdf.embedPng(photo.content);
    } catch {
      throw new ExciseError('Una foto non si apre: rifalla e riprova', 'EXCISE_INVALID_FILE');
    }
    // A photo wider than tall goes on a landscape page.
    const landscape = image.width > image.height;
    const page = pdf.addPage(landscape ? [A4.height, A4.width] : [A4.width, A4.height]);
    const scale = Math.min(page.getWidth() / image.width, page.getHeight() / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    page.drawImage(image, {
      x: (page.getWidth() - width) / 2,
      y: (page.getHeight() - height) / 2,
      width,
      height,
    });
  }
  return Buffer.from(await pdf.save());
}
