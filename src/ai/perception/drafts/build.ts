import type { CheckResult, Clarification, Evidence } from './contracts.js';
import type { DocumentText } from '../schemas/index.js';

/** SPE F6c: the small pieces every extractor of a photo builds its draft with. */

export const EVIDENCE_MAX = 300;

export function check(
  code: string,
  severity: CheckResult['severity'],
  message: string,
  ref: string,
): CheckResult {
  return { code, severity, message, ref, acceptable: severity === 'WARNING', accepted: null };
}

export const ask = (field: string, question: string, options: string[] = []): Clarification => ({
  id: field,
  field,
  question,
  options: options.slice(0, 5),
  answeredAt: null,
});

/** The line of a document where a piece is written. */
export function lineOf(doc: DocumentText, piece: string): Evidence {
  const plain = (t: string) => t.replace(/\s+/g, ' ').trim().toLocaleLowerCase('it-IT');
  for (const [p, page] of doc.pages.entries()) {
    for (const [l, line] of page.split(/\r?\n/).entries()) {
      if (plain(line).includes(plain(piece))) {
        return {
          mediaId: doc.mediaId,
          page: p + 1,
          line: l + 1,
          text: line.trim().slice(0, EVIDENCE_MAX),
        };
      }
    }
  }
  return { mediaId: doc.mediaId, page: 1, text: piece.slice(0, EVIDENCE_MAX) };
}
