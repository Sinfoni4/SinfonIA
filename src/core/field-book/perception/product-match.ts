import { sameText } from '../../land/field-book-link.js';
import { authorizationProblem, authorizationText, type Authorization } from '../authorization.js';
import { normal, shareWord } from '../field-values.js';

import type {
  CheckResult,
  Clarification,
  Evidence,
} from '../../../ai/perception/drafts/contracts.js';
import type { CopiedValue } from '../../../ai/perception/extract/copied-fields.js';
import type { DocumentText } from '../../../ai/perception/schemas/index.js';

/**
 * SPE F5b and F6b: which product of the catalog a voice message or a label names, by fixed rules.
 * The numbers of the official catalog are almost all taken: one digit read wrong is the number of
 * another product. So a number alone, read on a label, never chooses: the name of that product
 * must be on the label too, or be said. A doubt is a question, never a product.
 */

export type ProductFound = {
  id: string;
  name: string;
  registrationNumber: string | null;
  holder?: string | null;
  activeSubstances?: string | null;
  authorization?: Authorization;
};

export const EVIDENCE_MAX = 300;

export type Piece = CopiedValue & { evidence: Evidence; from: 'voice' | 'label'; ocr: boolean };

/** Registration numbers are written with and without the zeros in front. */
export const digits = (number: string) => number.replace(/\D/g, '').replace(/^0+/, '');

/** «Registrazione del Ministero della Salute n. 012345 del 1/2/2010», «Reg. Min. San. N° 3542». */
const REGISTRATION =
  /\breg(?:istrazione|istrato|\.)?(?![\p{L}])[^\d\n]{0,60}?\bn(?:r|um(?:ero)?)?\s?[.°º]?\s*(\d{3,6})(?![\d/])/giu;

/** The registration numbers printed on a label, each once. */
export function registrationNumbers(text: string): string[] {
  const found = new Map([...text.matchAll(REGISTRATION)].map((m) => [digits(m[1]), m[1]]));
  return [...found.values()];
}

/** The registration number by a fixed rule; none when the label shows two different ones. */
export function registrationOnLabel(text: string): CopiedValue[] {
  const found = registrationNumbers(text);
  return found.length === 1 ? [{ field: 'registrationNumber', text: found[0], confidence: 1 }] : [];
}

const wordsOf = (text: string): string[] =>
  normal(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether every word of the name of a product is written on the label. */
export function nameOnLabel(name: string, label: string): boolean {
  const all = wordsOf(name);
  const telling = all.filter((w) => w.length >= 2);
  const written = new Set(wordsOf(label));
  return all.length > 0 && (telling.length ? telling : all).every((w) => written.has(w));
}

export type Named = {
  /** What was said or read, for the evidence. */
  pieces: Piece[];
  /** The product of the catalog, when exactly one matches and nothing contradicts it. */
  found: ProductFound | null;
  /** The one with the number read, while its name is not seen: to ask, never to choose. */
  doubt: ProductFound | null;
  /** More products with the name said or read (a revoked one and a new one): to ask. */
  homonyms: ProductFound[];
  name: string | null;
  registration: string | null;
};

/** `label`: the text of the label, when the pieces were read there. */
export function productNamed(
  pieces: Piece[],
  products: readonly ProductFound[],
  label?: string,
): Named | null {
  const name = pieces.find((p) => p.field === 'product');
  const number = pieces.find((p) => p.field === 'registrationNumber');
  const registration = number ? digits(number.text) || null : null;
  if (!name && !registration) return null;
  const numbered = registration
    ? products.filter(
        (p) => p.registrationNumber !== null && digits(p.registrationNumber) === registration,
      )
    : [];
  const byNumber = numbered.length === 1 ? numbered[0] : null;
  const same = name ? products.filter((p) => sameText(p.name, name.text)) : [];
  const byName = same.length === 1 ? same[0] : null;
  // A number that is not the one of the product with that name: the name alone is not enough.
  const contradicted =
    byName?.registrationNumber &&
    registration &&
    digits(byName.registrationNumber) !== registration;
  const seen =
    byNumber !== null &&
    (label === undefined ||
      nameOnLabel(byNumber.name, label) ||
      (name !== undefined && shareWord(byNumber.name, name.text)));
  return {
    pieces: [name, registration ? number : undefined].filter((p) => p !== undefined),
    found: byNumber ? (seen ? byNumber : null) : contradicted ? null : byName,
    doubt: byNumber && !seen ? byNumber : null,
    homonyms: !registration && same.length > 1 ? same : [],
    name: name?.text ?? null,
    registration,
  };
}

/** «Rame 35 (reg. 012345, autorizzazione revocata dal …)»: to tell homonyms apart. */
export function productOption(p: ProductFound, day: string): string {
  const problem = p.authorization ? authorizationProblem(p.authorization, day) : null;
  const notes = [
    ...(p.registrationNumber ? [`reg. ${p.registrationNumber}`] : []),
    ...(problem ? [authorizationText(problem)] : []),
  ];
  return notes.length ? `${p.name} (${notes.join(', ')})` : p.name;
}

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

/** The question for a product that may be one of these; null when there is nothing to ask. */
export function productQuestion(named: Named, day: string): Clarification | null {
  if (named.doubt) {
    return ask(
      'product',
      `Il numero letto è di «${named.doubt.name}», ma sull’etichetta non trovo questo nome: è il prodotto giusto?`,
      [productOption(named.doubt, day)],
    );
  }
  if (named.homonyms.length === 0) return null;
  return ask(
    'product',
    `Nel catalogo ci sono più prodotti «${named.name}»: qual è, dal numero di registrazione?`,
    named.homonyms.map((p) => productOption(p, day)),
  );
}

/** A warning when the authorization had a problem on that day; never a block. */
export function authorizationCheck(p: ProductFound, day: string): CheckResult[] {
  const problem = p.authorization ? authorizationProblem(p.authorization, day) : null;
  return problem
    ? [
        check(
          'PRODUCT_NOT_AUTHORIZED',
          'WARNING',
          `${p.name}: ${authorizationText(problem)} secondo i dati del Ministero. Controlla se vale ancora un periodo per usare le scorte`,
          'product',
        ),
      ]
    : [];
}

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
