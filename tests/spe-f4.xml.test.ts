/**
 * SPE F4: a fuel invoice read from its XML, also in the signed envelope (.p7m), gives the same as its
 * prints; the plate in its own field, plates and products that disagree, credit notes; and files
 * anyone may have written (entities, depth, size, broken envelopes) are refused. Dato di prova.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { decimal, readEInvoices } from '../src/ai/perception/documents/e-invoice.js';
import { isP7m, unwrapP7m } from '../src/ai/perception/documents/p7m.js';
import { readMedia, type RouterReaders } from '../src/ai/perception/documents/router.js';
import { EInvoiceError, MAX_XML_BYTES } from '../src/ai/perception/documents/xml-tree.js';
import { detectMedia } from '../src/ai/perception/intake/detect.js';
import { extractFuelInvoice } from '../src/ai/perception/layouts/index.js';
import { findSchema, type Extraction } from '../src/ai/perception/schemas/index.js';
import {
  FUEL_INVOICE_SCHEMA_ID,
  fuelInvoiceChecks,
  registerExcisePerception,
} from '../src/core/excise/perception/register.js';

import {
  articleCode,
  invoicesOfPrint,
  invoiceXml,
  p7m,
  plateData,
  type XmlInvoice,
  type XmlRow,
} from './fixtures/perception/e-invoice-xml.js';
import { groupsSdiPages } from './fixtures/perception/fuel-prints-groups.js';
import { PRINT_CUSTOMER_VAT, sdiPages } from './fixtures/perception/fuel-prints.js';

const NUMERIC = new Set(['taxable', 'vat', 'total', 'liters', 'price', 'amount']);
const plain = (fields: Record<string, { value: string | null }>) =>
  Object.fromEntries(
    Object.entries(fields).map(([k, f]) => [
      k,
      f.value !== null && NUMERIC.has(k) ? Number(f.value) : f.value,
    ]),
  );
const values = (docs: Extraction[]) =>
  docs.map((d) => ({ data: plain(d.data), lines: (d.lines ?? []).map(plain) }));

const extract = (docs: Parameters<typeof extractFuelInvoice>[0]) =>
  extractFuelInvoice(docs, findSchema(FUEL_INVOICE_SCHEMA_ID)!.schema, { suppliers: [] });
const fromPrint = (pages: string[]) => extract([{ mediaId: 'm', readBy: 'text', pages }]);
function fromXml(content: Buffer | string): Extraction[] {
  const invoices = readEInvoices(Buffer.from(content));
  const pages = invoices.map((i) => i.text.join('\n'));
  return extract([{ mediaId: 'm', readBy: 'xml', pages, invoices }]);
}
const blocking = (d: Extraction) =>
  [...d.checks, ...fuelInvoiceChecks(d)]
    .filter((c) => c.severity === 'BLOCKING')
    .map((c) => c.code);

/** One invoice whose totals add up, from its rows. */
function invoice(rows: XmlRow[], more: Partial<XmlInvoice> = {}): XmlInvoice {
  const taxable = rows.reduce((s, r) => s + Number(r.total), 0);
  const vat = Math.round(taxable * 22) / 100;
  return {
    number: 'X1',
    date: '2026-10-31',
    total: (taxable + vat).toFixed(2),
    summary: [[taxable.toFixed(2), vat.toFixed(2)]],
    rows,
    ...more,
  };
}
const diesel = (more: Partial<XmlRow> = {}): XmlRow => ({
  description: 'GASOLIO del 03.10.2026 - Ore 07:45 - Km 9',
  quantity: '100.00',
  price: '1.50',
  total: '150.00',
  ...more,
});
/** Pays the contribution on the litres given, so only what a test looks at is blocking. */
const contribution = (liters: number): XmlRow => ({
  description: 'CONTRIBUTO CARBURANTE',
  quantity: liters.toFixed(2),
  price: '0.01',
  total: (liters * 0.01).toFixed(2),
});
const card = (plate: string): XmlRow => ({
  description: `Erogazioni Scheda 1101-Targa ${plate}`,
  quantity: '0.00',
  price: '0.00',
  total: '0.00',
});
const one = (rows: XmlRow[], more?: Partial<XmlInvoice>) =>
  fromXml(invoiceXml([invoice(rows, more)]))[0];
const errorOf = (content: Buffer | string) => {
  try {
    readEInvoices(Buffer.from(content));
  } catch (err: unknown) {
    if (err instanceof EInvoiceError) return err.code;
    throw err;
  }
  return null;
};

beforeAll(() => registerExcisePerception());

describe('a fuel invoice from its XML (SPE F4)', () => {
  it.each([
    ['newer form, three invoices in one file', () => sdiPages(), 3],
    ['older form, a refuelling row before each product', () => groupsSdiPages(), 1],
  ])('%s: the same header and rows as its print', (_name, pages, count) => {
    const xml = fromXml(invoiceXml(invoicesOfPrint(pages())));
    expect(xml).toHaveLength(count);
    expect(values(xml)).toEqual(values(fromPrint(pages())));
    expect(xml.map(blocking)).toEqual(fromPrint(pages()).map(blocking));
    expect(xml[0].meta).toMatchObject({ layoutId: 'fatturapa_xml.v1', layoutKind: 'print' });
  });

  it('every value says it comes from the XML, and points to its line in the text', () => {
    const file = Buffer.from(invoiceXml(invoicesOfPrint(sdiPages())));
    const texts = readEInvoices(file).map((i) => i.text);
    fromXml(file).forEach((doc, page) => {
      const fields = [...Object.values(doc.data), ...doc.lines!.flatMap((l) => Object.values(l))];
      for (const f of fields.filter((x) => x.value !== null)) {
        expect(f.source).toBe('xml');
        expect(f.evidence.length).toBeGreaterThan(0);
        for (const e of f.evidence) {
          expect(e.page).toBe(page + 1);
          expect(texts[page][e.line! - 1].slice(0, 300)).toBe(e.text);
        }
      }
      expect(doc.data.documentNumber.evidence[0].text).toBe(
        `Numero documento: ${doc.data.documentNumber.value}`,
      );
    });
    expect(texts[0].join('\n')).toContain(PRINT_CUSTOMER_VAT);
    expect(texts[0].join('\n')).toContain('Consorzio di prova & figli');
  });

  it('the plate and the day in their own field (TARGA)', () => {
    const doc = one([
      diesel({ description: 'GASOLIO AUTOTRAZIONE', other: plateData('ab 123 cd', '2026-10-03') }),
      contribution(100),
    ]);
    expect(plain(doc.lines![0])).toMatchObject({ plate: 'AB123CD', refuelDate: '2026-10-03' });
    expect(blocking(doc)).toEqual([]);
  });

  it('two different plates: none, and a person decides', () => {
    const onRow = one([
      card('AB123CD'),
      diesel({ other: plateData('EF456GH') }),
      contribution(100),
    ]);
    expect(onRow.lines![0].plate.value).toBeNull();
    expect(blocking(onRow)).toEqual(expect.arrayContaining(['PLATE_CONFLICT', 'PLATE_MISSING']));
    const onCard = one([
      { ...card('AB123CD'), other: plateData('EF456GH') },
      diesel(),
      contribution(100),
    ]);
    expect(onCard.lines![0].plate.value).toBeNull();
    expect(blocking(onCard)).toContain('PLATE_CONFLICT');
    // The same plate twice is one plate.
    const agree = one([
      card('AB123CD'),
      diesel({ other: plateData('AB123CD') }),
      contribution(100),
    ]);
    expect(agree.lines![0].plate.value).toBe('AB123CD');
    expect(blocking(agree)).toEqual([]);
  });

  it('the fuel code: names a product the description does not, and stops one it denies', () => {
    const code = (value: string) => articleCode('CARB', value);
    const named = one([
      card('AB123CD'),
      diesel({ description: 'Carburante del 03.10.2026', codes: code('27101944') }),
    ]);
    expect(named.lines![0].product.value).toBe('DIESEL');
    const hvo = one([card('AB123CD'), diesel({ codes: code('27101942') })]);
    expect(hvo.lines![0].product.value).toBe('HVO');
    // Farm diesel has the word but no refund.
    const farm = one([card('AB123CD'), diesel({ codes: code('27102011') })]);
    expect(farm.lines![0].product.value).toBe('OTHER');
    expect(blocking(farm)).toContain('PRODUCT_CONFLICT');
  });

  it('a row it does not know is not lost in silence: the totals do not add up', () => {
    const doc = one([
      card('AB123CD'),
      diesel(),
      contribution(100),
      diesel({ description: 'Voce' }),
    ]);
    expect(doc.lines).toHaveLength(2);
    expect(blocking(doc)).toEqual(['TOTALS']);
  });

  it('a discount: the net price; a period of one day: its day; of more days: none', () => {
    const net = one([
      card('AB123CD'),
      diesel({
        total: '140.00',
        discount:
          '<ScontoMaggiorazione><Tipo>SC</Tipo><Importo>0.10</Importo></ScontoMaggiorazione>',
      }),
    ]);
    expect(Number(net.lines![0].price.value)).toBe(1.4);
    const period = (end: string) =>
      one([
        card('AB123CD'),
        diesel({
          description: 'GASOLIO',
          period: `<DataInizioPeriodo>2026-10-05</DataInizioPeriodo><DataFinePeriodo>${end}</DataFinePeriodo>`,
        }),
      ]).lines![0].refuelDate.value;
    expect(period('2026-10-05')).toBe('2026-10-05');
    expect(period('2026-10-31')).toBeNull();
  });

  it('a credit note takes the litres away; an invoice of something else goes to a person', () => {
    const credit = one([card('AB123CD'), diesel(), contribution(100)], { type: 'TD04' });
    expect(plain(credit.data).documentKind).toBe('credit_note');
    expect(plain(credit.lines![0])).toMatchObject({ liters: -100, amount: -150 });
    const fee = one([{ description: 'QUOTA ANNUALE', total: '500.00' }], { type: 'TD01' });
    expect(plain(fee.data)).toMatchObject({ taxable: 500, total: 610 });
    expect(blocking(fee)).toContain('NO_FUEL_LINES');
  });

  it('a total that is not written stays empty, and is asked', () => {
    const doc = one([card('AB123CD'), diesel(), contribution(100)], { total: null });
    expect(doc.data.total.value).toBeNull();
    expect(blocking(doc)).toEqual(['TOTALS_MISSING']);
  });

  it('decimals: only the form of the specifications, without empty zeros', () => {
    expect(['1.81500000', '0012.5', '-3.00', '7'].map(decimal)).toEqual([
      '1.815',
      '12.50',
      '-3.00',
      '7.00',
    ]);
    expect(['1,5', '1e3', '', 'NaN', '1.123456789'].map(decimal)).toEqual(Array(5).fill(null));
  });
});

describe('the signed envelope (.p7m)', () => {
  const xml = Buffer.from(invoiceXml(invoicesOfPrint(sdiPages())));
  it.each([
    ['DER', () => p7m(xml)],
    ['BER, content in pieces', () => p7m(xml, 'ber')],
    [
      'base64',
      () =>
        Buffer.from(
          p7m(xml)
            .toString('base64')
            .replace(/(.{64})/g, '$1\n'),
        ),
    ],
    [
      'PEM',
      () =>
        Buffer.from(`-----BEGIN PKCS7-----\n${p7m(xml).toString('base64')}\n-----END PKCS7-----\n`),
    ],
    ['signed twice', () => p7m(p7m(xml, 'ber'))],
  ])('%s: the same invoices, and the signature said not verified', async (_name, file) => {
    expect(unwrapP7m(file()).equals(xml)).toBe(true);
    expect(detectMedia(file())).toEqual({ kind: 'XML', mimeType: 'application/pkcs7-mime' });
    const read = await readMedia(
      { kind: 'XML', mimeType: 'application/pkcs7-mime', content: file() },
      { mode: 'LOCAL_ONLY', orgCloudOcr: false },
      {} as RouterReaders,
    );
    expect(read).toMatchObject({
      path: 'xml',
      readBy: 'xml',
      reason: 'e_invoice;p7m_signature_not_verified',
      pages: 3,
      cloudPages: 0,
      available: true,
    });
  });

  it('a file that is not an envelope is left as it is', () => {
    for (const other of [xml, Buffer.from('%PDF-1.4'), Buffer.from('testo'), Buffer.alloc(0)]) {
      expect(isP7m(other)).toBe(false);
      expect(unwrapP7m(other).equals(other)).toBe(true);
    }
  });

  it('cut, broken or without its file: refused with a code', () => {
    expect(errorOf(p7m(xml, 'detached'))).toBe('p7m_no_content');
    expect(errorOf(p7m(p7m(p7m(p7m(xml)))))).toBe('p7m_corrupt');
    for (const form of ['der', 'ber'] as const) {
      const whole = p7m(xml, form);
      for (const at of [16, 30, 60, 500, whole.length >> 1]) {
        expect(errorOf(whole.subarray(0, at))).toBe('p7m_corrupt');
      }
    }
    // Every byte of the structure changed in turn: an error with a code, or the file; never a crash.
    const small = p7m(Buffer.from('<x/>'));
    for (let i = 0; i < small.length; i++) {
      for (const v of [0x00, 0x7f, 0x80, 0xff]) {
        const broken = Buffer.from(small);
        broken[i] = v;
        expect(errorOf(broken)).not.toBeNull();
      }
    }
  });
});

describe('files anyone may have written', () => {
  const good = invoiceXml([invoice([diesel()])]);

  it('a document type is refused, so there are no entities to expand or to fetch', () => {
    const dtd = (inside: string) => good.replace('<p:Fatt', `<!DOCTYPE x ${inside}><p:Fatt`);
    expect(errorOf(dtd('[<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;">]'))).toBe(
      'xml_doctype',
    );
    expect(errorOf(dtd('SYSTEM "file:///etc/passwd"'))).toBe('xml_doctype');
    expect(errorOf(good.replace('GASOLIO', '&xxe;'))).toBe('xml_malformed');
  });

  it('too deep, too many elements, too large: refused quickly', () => {
    const started = Date.now();
    expect(errorOf('<a>'.repeat(100_000))).toBe('xml_too_complex');
    expect(errorOf(`<a>${'<b/>'.repeat(300_000)}</a>`)).toBe('xml_too_complex');
    // Also inside an element that is not kept.
    expect(errorOf(`<a><Signature>${'<b>'.repeat(100_000)}`)).toBe('xml_too_complex');
    expect(errorOf(Buffer.alloc(MAX_XML_BYTES + 1, ' '))).toBe('xml_too_large');
    expect(errorOf(p7m(Buffer.alloc(MAX_XML_BYTES + 1, ' ')))).toBe('xml_too_large');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('cut, not closed, or something else: refused with a code, never its content', () => {
    expect(errorOf(good.slice(0, good.length - 40))).toBe('xml_malformed');
    expect(errorOf(good.replace('</Descrizione>', ''))).toBe('xml_malformed');
    expect(errorOf('')).toBe('xml_malformed');
    expect(errorOf('<html><body>ciao</body></html>')).toBe('xml_not_invoice');
    expect(errorOf('<p:FatturaElettronica versione="FPR12"/>')).toBe('xml_not_invoice');
    expect(errorOf('<p:FatturaElettronicaSemplificata versione="FSM10"/>')).toBe('xml_simplified');
    expect(() => readEInvoices(Buffer.from('<segreto>'))).toThrow(/^E-invoice not read: \w+$/);
  });

  it('the encoding declared is used; bytes that are not in it are refused', () => {
    const accents = invoiceXml([invoice([diesel({ description: 'Quantità è' })])], 'ISO-8859-1');
    const read = (b: Buffer) => readEInvoices(b)[0].lines[0].description;
    expect(read(Buffer.from(accents, 'latin1'))).toBe('Quantità è');
    const utf16 = accents.replace('ISO-8859-1', 'UTF-16');
    expect(read(Buffer.from(`\ufeff${utf16}`, 'utf16le'))).toBe('Quantità è');
    expect(errorOf(Buffer.from(accents.replace('ISO-8859-1', 'UTF-8'), 'latin1'))).toBe(
      'xml_encoding',
    );
    expect(errorOf(accents.replace('ISO-8859-1', 'EBCDIC-X'))).toBe('xml_encoding');
  });

  it('a description cannot pass for a field of the header', () => {
    const doc = one([
      diesel({ description: 'GASOLIO\nNumero documento: FALSO\nTipo documento: TD04' }),
    ]);
    expect(plain(doc.data)).toMatchObject({ documentNumber: 'X1', documentKind: 'invoice' });
  });
});
