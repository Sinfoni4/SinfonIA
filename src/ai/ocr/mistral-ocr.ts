/**
 * ART-A2a: Mistral OCR for the scanned fuel invoices of the excise refund. The PDF is sent to the
 * provider (servers in the EU) and kept only in memory; the pages come back as Markdown, tables
 * included, and the deterministic reader and checks of the excise module do the rest.
 */

export type OcrPages = {
  /** The text of each page, in order. */
  pages: string[];
  /** Pages the provider billed. */
  pagesProcessed: number;
};

export interface PdfOcr {
  /** A PDF, or (SPE F2a) a photo when `mimeType` is an image type. */
  read(content: Buffer, mimeType?: string): Promise<OcrPages>;
}

/** A refusal or a failure of the provider: only the HTTP status, never the document or its text. */
export class PdfOcrError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'PdfOcrError';
  }
}

export const DEFAULT_OCR_MODEL = 'mistral-ocr-latest';
const MISTRAL_OCR_URL = 'https://api.mistral.ai/v1/ocr';
const DEFAULT_TIMEOUT_MS = 90_000;

type MistralOcrResponse = {
  pages?: Array<{ index?: unknown; markdown?: unknown }>;
  usage_info?: { pages_processed?: unknown };
};

/** `POST /v1/ocr` with the PDF (or the photo) as a data URL; no images are asked back. */
export function createMistralOcr(config: {
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): PdfOcr {
  const doFetch = config.fetchImpl ?? fetch;
  return {
    async read(content, mimeType) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      let res: Response;
      try {
        res = await doFetch(MISTRAL_OCR_URL, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: config.model ?? DEFAULT_OCR_MODEL,
            document: mimeType?.startsWith('image/')
              ? {
                  type: 'image_url',
                  image_url: `data:${mimeType};base64,${content.toString('base64')}`,
                }
              : {
                  type: 'document_url',
                  document_url: `data:application/pdf;base64,${content.toString('base64')}`,
                },
            include_image_base64: false,
          }),
          signal: controller.signal,
        });
      } catch (err: unknown) {
        const aborted = err instanceof Error && err.name === 'AbortError';
        throw new PdfOcrError(aborted ? 'OCR timeout' : 'OCR unreachable');
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        // The body can quote the request: only the status goes on.
        await res.body?.cancel().catch(() => undefined);
        throw new PdfOcrError(`OCR refused (HTTP ${res.status})`, res.status);
      }
      const body = (await res.json().catch(() => null)) as MistralOcrResponse | null;
      if (!body || !Array.isArray(body.pages))
        throw new PdfOcrError('OCR without pages', res.status);
      const pages = [...body.pages]
        .sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
        .map((p) => (typeof p.markdown === 'string' ? p.markdown : ''));
      const processed = body.usage_info?.pages_processed;
      return {
        pages,
        pagesProcessed: typeof processed === 'number' && processed >= 0 ? processed : pages.length,
      };
    },
  };
}
