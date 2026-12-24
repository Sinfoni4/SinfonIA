import { DocumentWorker } from '../../ocr/document-worker.js';
import { createMistralOcr } from '../../ocr/mistral-ocr.js';
import { DocumentTextExtractor, TesseractOcrEngine } from '../../ocr/text-extraction.js';
import { PhotoWorker } from '../vision/photo-reader.js';

import { withOcrRetries } from './mistral-ocr.adapter.js';

import type { RouterReaders } from './router.js';

/**
 * SPE F2a: the readers of the server for the perception jobs: one PDF worker, one photo worker, one Tesseract and,
 * only with PERCEPTION_CLOUD_OCR and a key, Mistral OCR with its retries. Created once, at start.
 */
export function createPerceptionReaders(options: {
  /** Pages of a scan read on the server, at most. */
  maxOcrPages: number;
  cloudOcr: { apiKey: string; model: string } | null;
}): RouterReaders {
  const pdf = new DocumentWorker();
  return {
    pdf,
    photos: new PhotoWorker(),
    tesseract: new DocumentTextExtractor({
      ocrEngine: new TesseractOcrEngine(),
      maxOcrPdfPages: options.maxOcrPages,
      documentWorker: pdf,
    }),
    mistral: options.cloudOcr ? withOcrRetries(createMistralOcr(options.cloudOcr)) : null,
    ...(options.cloudOcr ? { model: options.cloudOcr.model } : {}),
  };
}
