/**
 * SPE (ADR-003): lines of text from a PDF text layer or the Markdown of an OCR. Moved unchanged from
 * the excise invoice reader (ART-A2a).
 */

/** A line of text without the table pipes and Markdown marks, spaces collapsed. */
export function cleanLine(raw: string): string {
  return raw
    .replace(/\*\*|__|`/g, '')
    .replace(/^#+\s*/, '')
    .replace(/[|¦]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
