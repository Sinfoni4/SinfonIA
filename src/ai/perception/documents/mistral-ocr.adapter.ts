import { PdfOcrError, type OcrPages, type PdfOcr } from '../../ocr/mistral-ocr.js';

/**
 * SPE F2a: Mistral OCR for the perception engine, on the existing client (src/ai/ocr/mistral-ocr.ts).
 * A busy or failing provider (HTTP 429, 5xx, a timeout, no answer) is asked again, at most three
 * times in all, waiting longer each time; a refusal (another 4xx) is not, it would only repeat.
 * The last error goes up unchanged: the router then reads the file on the server (Tesseract).
 * The pages billed are counted by the job (OCR_PAGES, ADR-010), never here.
 */

export type RetryOptions = {
  /** Attempts in all, the first one included. */
  attempts?: number;
  /** Wait before the second attempt; doubled for each one after. */
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Worth asking again: no answer, too many requests, or a failure of the provider. */
export function isRetryableOcrError(err: unknown): boolean {
  if (!(err instanceof PdfOcrError)) return false;
  return err.status === undefined || err.status === 429 || err.status >= 500;
}

export function withOcrRetries(ocr: PdfOcr, options: RetryOptions = {}): PdfOcr {
  const attempts = Math.max(1, options.attempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 1_000;
  const sleep = options.sleep ?? wait;
  return {
    async read(content, mimeType): Promise<OcrPages> {
      for (let attempt = 1; ; attempt++) {
        try {
          return await ocr.read(content, mimeType);
        } catch (err: unknown) {
          if (attempt >= attempts || !isRetryableOcrError(err)) throw err;
          await sleep(baseDelayMs * 2 ** (attempt - 1));
        }
      }
    },
  };
}
