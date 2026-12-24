/**
 * SPE F2a: the read router, the retries of Mistral OCR, the schema registry and the header of an
 * invoice. No database: the readers are stand-ins, the texts are dato di prova.
 */
import { describe, expect, it, vi } from 'vitest';

import { createMistralOcr, PdfOcrError, type PdfOcr } from '../src/ai/ocr/mistral-ocr.js';
import { withOcrRetries } from '../src/ai/perception/documents/mistral-ocr.adapter.js';
import {
  readMedia,
  type RouterContext,
  type RouterReaders,
} from '../src/ai/perception/documents/router.js';
import {
  DEFAULT_SCHEMA_ID,
  findSchema,
  registerSchema,
} from '../src/ai/perception/schemas/index.js';
import { elevenDigitCheck } from '../src/ai/perception/shared/normalize/index.js';

import type { TextExtractionResult } from '../src/ai/ocr/text-extraction.js';
import type { PerceptionMode } from '@prisma/client';

const LONG_TEXT = 'Fattura di prova (dato di prova). '.repeat(10);

function readers(opts: {
  text?: string | null;
  mistral?: PdfOcr | null;
  local?: Partial<TextExtractionResult>;
}) {
  const pdf = {
    extract: vi.fn(() =>
      Promise.resolve({
        totalPages: 2,
        text: opts.text ?? null,
        images: [],
        ...(opts.text ? { pageTexts: [opts.text, 'pagina due'] } : {}),
      }),
    ),
    terminate: () => Promise.resolve(),
  };
  const tesseract = {
    extract: vi.fn((_content: Buffer, kind: string): Promise<TextExtractionResult> =>
      Promise.resolve({
        text: 'letto sul server',
        source: kind === 'pdf' ? 'ocr_pdf' : 'ocr_image',
        pages: 2,
        ocrPages: 2,
        pageTexts: ['letto sul server'],
        ...opts.local,
      }),
    ),
  };
  const r: RouterReaders = {
    pdf,
    tesseract,
    mistral: opts.mistral === undefined ? null : opts.mistral,
    model: 'mistral-ocr-latest',
  };
  return { r, pdf, tesseract };
}

const mistralOk = () => ({
  read: vi.fn(() => Promise.resolve({ pages: ['# Fattura', 'pagina 2'], pagesProcessed: 2 })),
});
const pdfFile = { kind: 'PDF' as const, mimeType: 'application/pdf', content: Buffer.from('%PDF') };
const photoFile = { kind: 'IMAGE' as const, mimeType: 'image/jpeg', content: Buffer.from('jpg') };
const ctx = (mode: PerceptionMode, orgCloudOcr = true): RouterContext => ({ mode, orgCloudOcr });

describe('read router (SPE F2a)', () => {
  it('reads the text layer of a PDF with text, page by page, and never the OCR', async () => {
    const mistral = mistralOk();
    const { r, tesseract } = readers({ text: LONG_TEXT, mistral });
    const read = await readMedia(pdfFile, ctx('CLOUD_EU'), r);
    expect(read).toMatchObject({
      path: 'pdf_text',
      readBy: 'text',
      reason: 'text_layer>=200',
      pages: 2,
      pageTexts: [LONG_TEXT, 'pagina due'],
      available: true,
      cloudPages: 0,
    });
    expect(mistral.read).not.toHaveBeenCalled();
    expect(tesseract.extract).not.toHaveBeenCalled();
  });

  // Every combination of mode, organization switch and server reader, for a scan and a photo.
  const cases: Array<{
    mode: PerceptionMode;
    org: boolean;
    server: boolean;
    by: string;
    why: string;
  }> = [
    { mode: 'LOCAL_ONLY', org: true, server: true, by: 'tesseract', why: 'mode=local_only' },
    { mode: 'LOCAL_ONLY', org: false, server: false, by: 'tesseract', why: 'mode=local_only' },
    {
      mode: 'SELF_HOSTED',
      org: true,
      server: true,
      by: 'tesseract',
      why: 'mode=self_hosted;sidecar_not_available',
    },
    {
      mode: 'CLOUD_EU',
      org: true,
      server: false,
      by: 'tesseract',
      why: 'cloud_ocr_unavailable_server',
    },
    { mode: 'CLOUD_EU', org: false, server: true, by: 'tesseract', why: 'cloud_ocr_disabled_org' },
    { mode: 'CLOUD_EU', org: true, server: true, by: 'mistral_ocr', why: 'mode=cloud_eu' },
  ];
  for (const c of cases) {
    it(`scan and photo, ${c.mode}, organization ${c.org ? 'on' : 'off'}, server ${c.server ? 'with' : 'without'} cloud OCR: ${c.by}`, async () => {
      const mistral = mistralOk();
      const { r, tesseract } = readers({ text: null, mistral: c.server ? mistral : null });
      const scan = await readMedia(pdfFile, ctx(c.mode, c.org), r);
      expect(scan.path).toBe('pdf_image');
      expect(scan.readBy).toBe(c.by);
      expect(scan.reason).toBe(`text_layer<200;${c.why}`);
      const shot = await readMedia(photoFile, ctx(c.mode, c.org), r);
      expect(shot.path).toBe('photo');
      expect(shot.readBy).toBe(c.by);
      expect(shot.reason).toBe(c.why);
      if (c.by === 'mistral_ocr') {
        expect(scan).toMatchObject({ cloudPages: 2, pages: 2, model: 'mistral-ocr-latest' });
        expect(mistral.read).toHaveBeenNthCalledWith(1, pdfFile.content, undefined);
        expect(mistral.read).toHaveBeenNthCalledWith(2, photoFile.content, 'image/jpeg');
        expect(tesseract.extract).not.toHaveBeenCalled();
      } else {
        expect(mistral.read).not.toHaveBeenCalled();
        expect(scan.cloudPages).toBe(0);
        expect(tesseract.extract).toHaveBeenNthCalledWith(1, pdfFile.content, 'pdf');
        expect(tesseract.extract).toHaveBeenNthCalledWith(2, photoFile.content, 'jpeg');
      }
    });
  }

  it('falls back on Tesseract when Mistral fails, and says why', async () => {
    const refused = { read: vi.fn(() => Promise.reject(new PdfOcrError('down', 503))) };
    const { r } = readers({ text: null, mistral: refused });
    const read = await readMedia(pdfFile, ctx('CLOUD_EU'), r);
    expect(read.readBy).toBe('tesseract');
    expect(read.reason).toBe('text_layer<200;mistral_failed=http_503;fallback=tesseract');
    const silent = { read: vi.fn(() => Promise.reject(new PdfOcrError('OCR timeout'))) };
    const again = await readMedia(photoFile, ctx('CLOUD_EU'), readers({ mistral: silent }).r);
    expect(again.reason).toBe('mistral_failed=no_answer;fallback=tesseract');
  });

  it('lets an unexpected error go up instead of hiding it', async () => {
    const broken = { read: vi.fn(() => Promise.reject(new TypeError('bug'))) };
    const { r } = readers({ text: null, mistral: broken });
    await expect(readMedia(pdfFile, ctx('CLOUD_EU'), r)).rejects.toThrow('bug');
  });

  it('keeps a short text layer the server extractor chose, and says so', async () => {
    const { r } = readers({ text: null, local: { source: 'pdf_text', ocrPages: undefined } });
    const read = await readMedia(pdfFile, ctx('LOCAL_ONLY'), r);
    expect(read.readBy).toBe('text');
    expect(read.reason).toBe('text_layer<200;mode=local_only;short_text_layer_kept');
  });

  it('says that an XML is not an invoice and audio is not for the router, without OCR', async () => {
    const { r, pdf, tesseract } = readers({ mistral: mistralOk() });
    const xml = await readMedia(
      { kind: 'XML', mimeType: 'application/xml', content: Buffer.from('<x/>') },
      ctx('CLOUD_EU'),
      r,
    );
    expect(xml).toMatchObject({
      path: 'xml',
      readBy: 'none',
      reason: 'xml_not_invoice',
      available: false,
      pageTexts: [],
    });
    const audio = await readMedia(
      { kind: 'AUDIO', mimeType: 'audio/ogg', content: Buffer.from('OggS') },
      ctx('CLOUD_EU'),
      r,
    );
    expect(audio).toMatchObject({ path: 'audio', reason: 'audio_read_on_arrival' });
    expect(pdf.extract).not.toHaveBeenCalled();
    expect(tesseract.extract).not.toHaveBeenCalled();
  });

  it('times the read', async () => {
    const times = [1_000, 1_250];
    const { r } = readers({ text: LONG_TEXT });
    const read = await readMedia(pdfFile, ctx('LOCAL_ONLY'), { ...r, clock: () => times.shift()! });
    expect(read.durationMs).toBe(250);
  });
});

describe('Mistral OCR retries (SPE F2a)', () => {
  const sleeps: number[] = [];
  const sleep = (ms: number) => {
    sleeps.push(ms);
    return Promise.resolve();
  };

  it('asks again on 429, 5xx and no answer, waiting longer each time', async () => {
    sleeps.length = 0;
    const read = vi
      .fn<PdfOcr['read']>()
      .mockRejectedValueOnce(new PdfOcrError('busy', 429))
      .mockRejectedValueOnce(new PdfOcrError('OCR timeout'))
      .mockResolvedValueOnce({ pages: ['ok'], pagesProcessed: 1 });
    const ocr = withOcrRetries({ read }, { baseDelayMs: 100, sleep });
    await expect(ocr.read(Buffer.from('x'), 'image/png')).resolves.toEqual({
      pages: ['ok'],
      pagesProcessed: 1,
    });
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith(Buffer.from('x'), 'image/png');
    expect(sleeps).toEqual([100, 200]);
  });

  it('stops after three attempts, and never retries a refusal', async () => {
    sleeps.length = 0;
    const down = vi.fn<PdfOcr['read']>().mockRejectedValue(new PdfOcrError('down', 502));
    await expect(withOcrRetries({ read: down }, { sleep }).read(Buffer.from('x'))).rejects.toThrow(
      'down',
    );
    expect(down).toHaveBeenCalledTimes(3);
    const refused = vi.fn<PdfOcr['read']>().mockRejectedValue(new PdfOcrError('no', 401));
    await expect(
      withOcrRetries({ read: refused }, { sleep }).read(Buffer.from('x')),
    ).rejects.toThrow('no');
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('sends a photo as an image and a PDF as a document', async () => {
    const bodies: Array<{ document: Record<string, string> }> = [];
    const fetchImpl = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(init?.body as string) as { document: Record<string, string> });
      return Promise.resolve(
        new Response(JSON.stringify({ pages: [{ index: 0, markdown: 'testo' }] }), {
          status: 200,
        }),
      );
    });
    const ocr = createMistralOcr({ apiKey: 'chiave-di-prova', fetchImpl });
    await ocr.read(Buffer.from('foto'), 'image/webp');
    await ocr.read(Buffer.from('pdf'));
    expect(bodies[0].document).toEqual({
      type: 'image_url',
      image_url: `data:image/webp;base64,${Buffer.from('foto').toString('base64')}`,
    });
    expect(bodies[1].document.type).toBe('document_url');
    expect(bodies[1].document.document_url).toMatch(/^data:application\/pdf;base64,/);
  });
});

describe('schema registry (SPE F2a)', () => {
  const extract = () => [{ data: {}, checks: [] }];
  const base = {
    id: 'prova.registro.v1',
    version: '1.0.0',
    title: 'Prova',
    reviewPolicy: 'always',
    fields: [{ name: 'numero', label: 'Numero', type: 'string', required: true }],
  };

  it('has the invoice header as the default schema', () => {
    const header = findSchema(DEFAULT_SCHEMA_ID);
    expect(header?.schema.fields.map((f) => f.name)).toEqual([
      'documentKind',
      'supplierVat',
      'documentNumber',
      'documentDate',
      'taxable',
      'vat',
      'total',
    ]);
    expect(header?.schema.reviewPolicy).toBe('always');
  });

  it('refuses a wrong schema when it is registered, never later', () => {
    expect(() => registerSchema({ ...base, id: 'Prova senza punti' }, extract)).toThrow();
    expect(() =>
      registerSchema(
        { ...base, id: 'prova.enum.v1', fields: [{ ...base.fields[0], type: 'enum' }] },
        extract,
      ),
    ).toThrow();
    expect(() =>
      registerSchema(
        { ...base, id: 'prova.doppio.v1', fields: [base.fields[0], base.fields[0]] },
        extract,
      ),
    ).toThrow();
    expect(() => registerSchema({ ...base, id: 'prova.extra.v1', extra: true }, extract)).toThrow();
    registerSchema(base, extract);
    expect(() => registerSchema(base, extract)).toThrow('già registrato');
  });
});

// --- the header of an invoice ----------------------------------------------------------------------

const vatOf = (first10: string) => first10 + String(elevenDigitCheck(first10));
const SUPPLIER = vatOf('0123456789');
const CUSTOMER = vatOf('0987654321');
const TRANSMITTER = vatOf('0555555555');

function header(pages: string[], readBy: 'text' | 'tesseract' = 'text') {
  const { schema, extract } = findSchema(DEFAULT_SCHEMA_ID)!;
  const documents = extract([{ mediaId: 'm1', readBy, pages }], schema, { suppliers: [] });
  expect(documents).toHaveLength(1);
  return documents[0];
}
const codes = (checks: Array<{ code: string }>) => checks.map((c) => c.code);

describe('invoice header (SPE F2a)', () => {
  it('reads an invoice with its labels, each value with its page and line', () => {
    const { data, checks } = header([
      [
        'Carburanti di prova S.r.l. (dato di prova)',
        'Cedente/prestatore',
        `Partita IVA IT${SUPPLIER}`,
        'Cliente: Officina di prova',
        `P.IVA ${CUSTOMER}`,
        'Fattura n. 42/2026 del 05/03/2026',
      ].join('\n'),
      ['Totale imponibile 1.000,00', 'Totale IVA 220,00', 'Totale documento', '1.220,00'].join(
        '\n',
      ),
    ]);
    expect(checks).toEqual([]);
    expect(data.supplierVat).toMatchObject({
      value: SUPPLIER,
      source: 'layout_rule',
      resolution: { status: 'matched' },
    });
    expect(data.documentNumber.value).toBe('42/2026');
    expect(data.documentNumber.evidence).toEqual([
      { mediaId: 'm1', page: 1, line: 6, text: 'Fattura n. 42/2026 del 05/03/2026' },
    ]);
    expect(data.documentDate.value).toBe('2026-03-05');
    expect(data.documentKind.value).toBe('invoice');
    expect(data.taxable.value).toBe('1000.00');
    expect(data.vat.value).toBe('220.00');
    // The total alone on the line after its label: both lines are its evidence.
    expect(data.total.value).toBe('1220.00');
    expect(data.total.evidence.map((e) => [e.page, e.line])).toEqual([
      [2, 3],
      [2, 4],
    ]);
  });

  it('reads the «Etichetta: valore» print of an electronic invoice (SdI)', () => {
    const { data, checks } = header([
      [
        'Dati relativi alla trasmissione',
        `Identificativo del trasmittente: IT${TRANSMITTER}`,
        'Dati del cedente / prestatore',
        `Identificativo fiscale ai fini IVA: IT${SUPPLIER}`,
        'Dati del cessionario / committente',
        `Identificativo fiscale ai fini IVA: IT${CUSTOMER}`,
        'Tipologia documento: TD24 (fattura differita)',
        'Data documento: 2026-10-31 (31 Ottobre 2026)',
        'Numero documento: V100042',
        'Importo totale documento: 1220.00',
        'Aliquota IVA (%): 22.00',
        'Totale imponibile/importo: 1000.00',
        'Totale imposta: 220.00',
      ].join('\n'),
    ]);
    expect(checks).toEqual([]);
    expect(data.supplierVat.value).toBe(SUPPLIER);
    expect(data.documentNumber.value).toBe('V100042');
    expect(data.documentDate.value).toBe('2026-10-31');
    expect(data.total.value).toBe('1220.00');
    expect(data.taxable.value).toBe('1000.00');
    expect(data.vat.value).toBe('220.00');
  });

  it('leaves empty what it does not find, and sends the draft to a person', () => {
    const { data, checks } = header(['Documento di prova senza dati (dato di prova)']);
    expect(data.documentNumber).toEqual({
      value: null,
      confidence: null,
      source: 'layout_rule',
      evidence: [],
    });
    expect(checks.filter((c) => c.code === 'FIELD_MISSING').map((c) => c.ref)).toEqual([
      'supplierVat',
      'documentNumber',
      'documentDate',
      'total',
    ]);
    expect(checks.every((c) => c.severity === 'BLOCKING')).toBe(true);
  });

  it('warns on totals that do not add up, unsure suppliers, wrong VAT numbers and scans', () => {
    const sums = header([
      `Fattura n. 7 del 01/02/2026\nP.IVA ${SUPPLIER}\nTotale imponibile 100,00\nTotale IVA 22,00\nTotale documento 150,00`,
    ]);
    expect(codes(sums.checks)).toEqual(['TOTALS_MISMATCH']);

    const two = header([
      `Fattura n. 7 del 01/02/2026\nP.IVA ${SUPPLIER}\nP.IVA ${CUSTOMER}\nTotale documento 10,00`,
    ]);
    expect(two.data.supplierVat).toMatchObject({
      value: SUPPLIER,
      resolution: { status: 'ambiguous', candidates: [SUPPLIER, CUSTOMER] },
    });
    expect(codes(two.checks)).toEqual(['SUPPLIER_UNCERTAIN']);

    const wrong = header([
      `Fattura n. 7 del 01/02/2026\nP.IVA 01234567890\nTotale documento 10,00`,
    ]);
    expect(wrong.data.supplierVat.value).toBeNull();
    expect(codes(wrong.checks)).toEqual(['VAT_NUMBER_INVALID', 'FIELD_MISSING']);

    const scan = header(
      [`Fattura n. 7 del 01/02/2026\nP.IVA ${SUPPLIER}\nTotale documento 10,00`],
      'tesseract',
    );
    expect(scan.data.total.source).toBe('ocr_rule');
    expect(codes(scan.checks)).toEqual(['READ_BY_OCR']);
  });

  it('recognizes a credit note', () => {
    const { data } = header([
      `Nota di credito n. 3 del 10/04/2026\nP.IVA ${SUPPLIER}\nTotale documento 12,00`,
    ]);
    expect(data.documentKind.value).toBe('credit_note');
    expect(data.documentNumber.value).toBe('3');
  });
});
