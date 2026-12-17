/**
 * Fase ART-A2a (ART-32): the reader of the SAVO invoices and the checks, on the anonymized
 * invoice n. 0001419/2026 (dato di prova): as the Markdown of Mistral OCR and as the text layer of a
 * PDF, and on tampered copies, each failing with a clear message (test 3 of the specification).
 */
import { describe, expect, it } from 'vitest';

import { createMistralOcr, PdfOcrError } from '../src/ai/ocr/mistral-ocr.js';
import {
  checkInvoice,
  openBlocking,
  type CheckInvoice,
  type CheckLine,
} from '../src/core/excise/excise-invoice-checks.js';
import { parseAmount, parseInvoice } from '../src/core/excise/excise-invoice-parser.js';

import {
  CUSTOMER_VAT,
  type SAVO_FIXTURE,
  SUPPLIER_VAT,
  savoMarkdown,
  savoPlainText,
  type SavoOptions,
} from './fixtures/excise/savo-invoice.js';

function read(pages: string[]) {
  const parsed = parseInvoice(pages, 'SAVO');
  const lines: CheckLine[] = parsed.lines.map((l) => ({
    ...l,
    id: `l-${l.position}`,
    excludedReason: null,
  }));
  const invoice: CheckInvoice = {
    kind: parsed.kind,
    number: parsed.number,
    issueDate: parsed.issueDate,
    taxable: parsed.taxable,
    vat: parsed.vat,
    total: parsed.total,
    creditOfId: null,
    customerVatFound: parsed.vatNumbers.includes(CUSTOMER_VAT),
    supplierKnown: parsed.vatNumbers.includes(SUPPLIER_VAT),
    reader: 'SAVO',
    duplicateOf: null,
  };
  return { parsed, lines, invoice };
}

const known = new Set(['AA000AA', 'BB000BB']);
const issuesOf = (o: SavoOptions = {}, form = savoMarkdown) => {
  const { lines, invoice } = read(form(o));
  return checkInvoice(invoice, lines, { knownPlates: known, accepted: [] });
};

describe('amounts as printed', () => {
  it('reads Italian and OCR forms', () => {
    expect(parseAmount('2.283,35')).toBe('2283.35');
    expect(parseAmount('1,4360')).toBe('1.4360');
    expect(parseAmount('344.14')).toBe('344.14');
    expect(parseAmount('1.4360')).toBe('1.4360');
    expect(parseAmount('6.022')).toBe('6022');
    expect(parseAmount('-12,50')).toBe('-12.50');
    expect(parseAmount('LT')).toBeNull();
  });
});

describe.each([
  ['Mistral OCR (Markdown)', savoMarkdown],
  ['text layer of a PDF', savoPlainText],
])('the SAVO invoice read from %s', (_name, form) => {
  it('finds the header, every line with its block and plate, and the totals', () => {
    const { parsed } = read(form());
    expect(parsed).toMatchObject({
      kind: 'INVOICE',
      number: '0001419/2026',
      issueDate: '2026-07-31',
      taxable: '6022.06',
      vat: '1324.85',
      total: '7346.91',
    });
    expect(parsed.vatNumbers).toEqual([SUPPLIER_VAT, CUSTOMER_VAT]);
    const diesel = parsed.lines.filter((l) => l.product === 'DIESEL');
    expect(diesel).toHaveLength(12);
    expect(diesel[0]).toMatchObject({
      block: '470',
      plate: 'AA000AA',
      refuelDate: '2026-07-03',
      refuelTime: '16:47',
      liters: '356.07',
      price: '1.4360',
      amount: '511.32',
      litersDerived: false,
      page: 1,
    });
    expect(diesel.at(-1)?.plate).toBe('BB000BB');
    const total = diesel.reduce((s, l) => s + Number(l.liters), 0);
    expect(total.toFixed(2)).toBe('3662.34');
    expect(parsed.lines.filter((l) => l.product === 'ADBLUE')).toHaveLength(6);
    expect(parsed.lines.filter((l) => l.product === 'FUEL_CONTRIBUTION')).toHaveLength(2);
    expect(parsed.lines.filter((l) => l.product === 'UREA_CONTRIBUTION')).toHaveLength(2);
  });

  it('passes every check with no one looking', () => {
    expect(issuesOf({}, form)).toEqual([]);
  });
});

describe('a line left out of the refund (ART-A2b)', () => {
  it('still counts in the contributions and totals: it is on the invoice', () => {
    const { lines, invoice } = read(savoMarkdown());
    const first = lines.find((l) => l.product === 'DIESEL')!;
    first.excludedReason = 'Rifornimento di un mezzo a noleggio';
    const issues = checkInvoice(invoice, lines, { knownPlates: known, accepted: [] });
    expect(openBlocking(issues)).toEqual([]);
  });
});

describe('a tampered copy fails with a clear message (test 3)', () => {
  const blocking = (o: SavoOptions) =>
    openBlocking(issuesOf(o)).map((i) => [i.code, i.message] as const);

  it('litres × price is not the amount', () => {
    expect(
      blocking({ edit: (f) => void (f.blocchi[0].gasolio[0].importo = '520.00') }),
    ).toContainEqual(['LINE_MATH', 'Riga 1: 356,07 litri × 1,436 € fa 511,32 €, non 520,00 €.']);
  });

  it('the diesel of a block is not the litres of its contribution', () => {
    const found = blocking({
      edit: (f) =>
        void Object.assign(f.blocchi[0].contributo_carburante!, {
          litri: '2300.00',
          importo: '39.10',
        }),
    });
    expect(found).toContainEqual([
      'FUEL_CONTRIBUTION',
      'Scheda 470 (AA000AA): le righe di gasolio fanno 2.283,35 litri, il contributo ne conta 2.300,00.',
    ]);
  });

  it('the AdBlue of a block is not the litres of the urea contribution', () => {
    const found = blocking({
      edit: (f) => void (f.blocchi[1].contributo_urea!.litri = '70.00'),
    });
    expect(found.map(([code]) => code)).toContain('UREA_CONTRIBUTION');
  });

  it('a line missing from the reading breaks the totals', () => {
    const found = blocking({ edit: (f) => void f.blocchi[0].gasolio.pop() });
    expect(found.map(([code]) => code)).toEqual(
      expect.arrayContaining(['FUEL_CONTRIBUTION', 'TOTALS']),
    );
  });

  it('a plate that is not Italian goes to a person', () => {
    const found = blocking({ edit: (f) => void (f.blocchi[1].targa = 'X1234') });
    expect(found.filter(([code]) => code === 'PLATE_FORMAT')).toHaveLength(3);
  });

  it('a refuelling after the date of the invoice', () => {
    const found = blocking({ edit: (f) => void (f.blocchi[0].gasolio[0].data = '2026-08-02') });
    expect(found).toContainEqual([
      'DATE_AFTER_INVOICE',
      'Riga 1: rifornimento del 02/08/2026, dopo la fattura del 31/07/2026.',
    ]);
  });

  it('an invoice made out to another company', () => {
    expect(blocking({ customerVat: '11111111111' }).map(([c]) => c)).toContain('CUSTOMER_VAT');
  });

  it('a new plate becomes a vehicle to confirm, without stopping the invoice', () => {
    const { lines, invoice } = read(savoMarkdown());
    const issues = checkInvoice(invoice, lines, {
      knownPlates: new Set(['AA000AA']),
      accepted: [],
    });
    expect(issues.map((i) => [i.code, i.severity])).toEqual([['NEW_PLATE', 'WARNING']]);
  });

  it('a credit note asks for the invoice it corrects, and its litres are negative', () => {
    const { parsed, lines, invoice } = read(savoMarkdown({ creditNote: true }));
    expect(parsed.kind).toBe('CREDIT_NOTE');
    expect(parsed.lines[0]?.liters).toBe('-356.07');
    const codes = checkInvoice(invoice, lines, { knownPlates: known, accepted: [] }).map(
      (i) => i.code,
    );
    expect(codes).toEqual(['CREDIT_NOTE_LINK']);
  });

  it('a check let pass by a person, with the reason, no longer blocks', () => {
    const o = {
      edit: (f: typeof SAVO_FIXTURE) =>
        void Object.assign(f.blocchi[0].contributo_carburante!, {
          litri: '2300.00',
          importo: '39.10',
        }),
    };
    const { lines, invoice } = read(savoMarkdown(o));
    const issues = checkInvoice(invoice, lines, {
      knownPlates: known,
      accepted: [{ code: 'FUEL_CONTRIBUTION', ref: '470', reason: 'Conguaglio del fornitore' }],
    });
    expect(openBlocking(issues).map((i) => i.code)).toEqual(['TOTALS']);
  });
});

describe('Mistral OCR', () => {
  it('sends the PDF as a data URL and returns the pages in order', async () => {
    const sent: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    const ocr = createMistralOcr({
      apiKey: 'chiave-di-prova',
      fetchImpl: (url, init) => {
        sent.push({
          url: url as string,
          body: JSON.parse(init?.body as string) as Record<string, unknown>,
          auth: new Headers(init?.headers).get('authorization'),
        });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              pages: [
                { index: 1, markdown: 'seconda' },
                { index: 0, markdown: 'prima' },
              ],
              usage_info: { pages_processed: 2 },
            }),
            { status: 200 },
          ),
        );
      },
    });
    const result = await ocr.read(Buffer.from('%PDF-1.4 prova'));
    expect(result).toEqual({ pages: ['prima', 'seconda'], pagesProcessed: 2 });
    expect(sent[0]?.url).toBe('https://api.mistral.ai/v1/ocr');
    expect(sent[0]?.auth).toBe('Bearer chiave-di-prova');
    expect(sent[0]?.body).toMatchObject({
      model: 'mistral-ocr-latest',
      include_image_base64: false,
      document: {
        type: 'document_url',
        document_url: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 prova').toString('base64')}`,
      },
    });
  });

  it('a refusal gives only the status, never the text of the answer', async () => {
    const ocr = createMistralOcr({
      apiKey: 'chiave-di-prova',
      fetchImpl: () =>
        Promise.resolve(new Response('{"message":"dettagli del documento"}', { status: 401 })),
    });
    const error = await ocr.read(Buffer.from('%PDF')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PdfOcrError);
    expect((error as PdfOcrError).message).toBe('OCR refused (HTTP 401)');
  });
});
