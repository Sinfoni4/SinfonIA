import {
  canCopy,
  copyFields,
  type CopiedValue,
  type CopyField,
} from '../perception/extract/copied-fields.js';

import type { LLMClient } from '../interpreter/interpreter.service.js';
import type { AITraceRecord } from '../tracing/ai.tracer.js';

/**
 * Fase 4E-2 (QD-10, WF-B): the AI proposes the fields of an entry of the field book, from a
 * sentence written in chat or from the text of a label read with OCR.
 *
 * - Only a proposal: what the AI returns are pieces of the text, each with a confidence; the
 *   chat matches them with the company's plots, products, operators, and asks the rest.
 * - Fail-closed: an error, a timeout, an answer that is not the expected JSON, or a text that
 *   tries to give orders to the AI give no proposal at all, never a partial guess.
 * - A piece that is not written in the text is dropped: nothing invented passes.
 * - Codes, IBAN, emails and phone numbers are masked before the text leaves the server; the photo
 *   never leaves it (only the text read on the server).
 * SPE F5b: the defences are those of the common extractor (perception/extract/copied-fields.ts).
 */

export type ProposalSource = 'text' | 'label';

/** A field the AI may fill: its key, its name, and the choices when it has them. */
export type ProposalField = CopyField;

export type ProposedValue = CopiedValue;

export type Proposal = {
  source: ProposalSource;
  values: ProposedValue[];
  provider: string;
  model: string;
  /** SHA-256 of the text read: the text itself is not kept. */
  inputHash: string;
  /** Mean OCR confidence 0-100 of a label; null for a sentence. */
  ocrConfidence: number | null;
  /** Pages read with OCR (a label is one photo). */
  ocrPages: number;
};

/** The text of a photo read on the server; null when the file is not a photo. */
export type ReadImage = (
  content: Buffer,
) => Promise<{ text: string; confidence: number; pages: number } | null>;

export type FieldBookExtractorDeps = {
  llm: LLMClient;
  /** Records each call to the AI (and its usage). */
  trace?: (record: AITraceRecord) => void;
  readImage?: ReadImage;
  timeoutMs?: number;
  /** Below this mean OCR confidence (0-100) the label is not read. */
  minOcrConfidence?: number;
};

const MAX_INPUT = 1_000;
const MAX_LABEL_TEXT = 4_000;
const DEFAULT_MIN_OCR = 60;
const ACTION = 'field_book_proposal';

/** The label fields: what identifies the product, never its doses (limits, not what was used). */
export const LABEL_FIELDS: ProposalField[] = [
  { key: 'product', label: 'Nome commerciale del prodotto', type: 'text' },
  { key: 'registrationNumber', label: 'Numero di registrazione del Ministero', type: 'text' },
];

const WHAT: Record<ProposalSource, string> = {
  text: 'una frase scritta da un agricoltore per il quaderno di campagna',
  label: "il testo letto con OCR dall'etichetta di un prodotto fitosanitario o di un concime",
};
const LABEL_RULE =
  'Dell’etichetta interessano solo nome commerciale e numero di registrazione: mai le dosi.';

export class FieldBookExtractor {
  private readonly minOcrConfidence: number;

  constructor(private readonly deps: FieldBookExtractorDeps) {
    this.minOcrConfidence = deps.minOcrConfidence ?? DEFAULT_MIN_OCR;
  }

  /** Whether a real AI is configured (not the disabled or stub client). */
  available(): boolean {
    return canCopy(this.deps);
  }

  /** The fields written in a sentence; null when nothing can be proposed (fail-closed). */
  async fromText(input: {
    tenantId: string;
    userId: string;
    fields: ProposalField[];
    text: string;
  }): Promise<Proposal | null> {
    const text = input.text.trim().slice(0, MAX_INPUT);
    if (!text || !this.available()) return null;
    return this.extract(input, 'text', text, null, 0);
  }

  /** Name and registration number from the photo of a label; null when it cannot be read. */
  async fromLabel(input: {
    tenantId: string;
    userId: string;
    content: Buffer;
  }): Promise<Proposal | null> {
    if (!this.available() || !this.deps.readImage) return null;
    let read: Awaited<ReturnType<ReadImage>>;
    try {
      read = await this.deps.readImage(input.content);
    } catch {
      return null;
    }
    if (!read) return null;
    const text = read.text.trim().slice(0, MAX_LABEL_TEXT);
    if (text.length < 10 || read.confidence < this.minOcrConfidence) return null;
    return this.extract(
      { ...input, fields: LABEL_FIELDS },
      'label',
      text,
      Math.round(read.confidence),
      read.pages,
    );
  }

  private async extract(
    input: { tenantId: string; userId: string; fields: ProposalField[] },
    source: ProposalSource,
    text: string,
    ocrConfidence: number | null,
    ocrPages: number,
  ): Promise<Proposal | null> {
    const copied = await copyFields(this.deps, {
      tenantId: input.tenantId,
      userId: input.userId,
      fields: input.fields,
      text,
      what: WHAT[source],
      ...(source === 'label' ? { rule: LABEL_RULE } : {}),
      action: ACTION,
      requestPrefix: 'fb',
    });
    return copied && { source, ...copied, ocrConfidence, ocrPages };
  }
}
