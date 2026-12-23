/**
 * SPE F3c: the two prints of an electronic invoice as the real ones of 2023-2026 write them (dato di
 * prova): the older form with a refuelling row before each product, the articles broken over lines
 * and pages, petrol, invoices of something else. A plate is never guessed.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { extractFuelInvoice } from '../src/ai/perception/layouts/index.js';
import { findSchema, type Extraction } from '../src/ai/perception/schemas/index.js';
import { shadowReady } from '../src/core/excise/excise-reading.service.js';
import {
  FUEL_INVOICE_SCHEMA_ID,
  fuelInvoiceChecks,
  registerExcisePerception,
} from '../src/core/excise/perception/register.js';

import {
  cardAssoPages,
  feeAssoPages,
  GROUPS_HEADER,
  GROUPS_ROWS,
  groupsAssoPages,
  groupsSdiPages,
} from './fixtures/perception/fuel-prints-groups.js';

const NUMERIC = new Set(['liters', 'price', 'amount']);
const read = (pages: string[]) =>
  extractFuelInvoice(
    [{ mediaId: 'm', readBy: 'text', pages }],
    findSchema(FUEL_INVOICE_SCHEMA_ID)!.schema,
    { suppliers: [] },
  );
const header = (d: Extraction) =>
  Object.fromEntries(Object.keys(GROUPS_HEADER).map((k) => [k, d.data[k]?.value ?? null]));
const rows = (d: Extraction) =>
  (d.lines ?? []).map((l) =>
    Object.fromEntries(
      Object.keys(GROUPS_ROWS[0]).map((k) => {
        const v = l[k]?.value ?? null;
        return [k, v !== null && NUMERIC.has(k) ? Number(v) : v];
      }),
    ),
  );
const expected = GROUPS_ROWS.map((r) => ({
  ...r,
  liters: Number(r.liters),
  price: Number(r.price),
  amount: Number(r.amount),
}));
const blocking = (d: Extraction) =>
  fuelInvoiceChecks(d)
    .filter((c) => c.severity === 'BLOCKING')
    .map((c) => c.code);

describe('when an organization can move to SPE (decision 1a)', () => {
  it('counts only the invoices that can be compared', () => {
    const none = { worse: 0, failed: 0 };
    expect(shadowReady({ total: 20, documents: 0, ...none })).toBe(true);
    expect(shadowReady({ total: 20, documents: 1, ...none })).toBe(false);
    expect(shadowReady({ total: 21, documents: 1, ...none })).toBe(true);
    expect(shadowReady({ total: 30, documents: 0, worse: 1, failed: 0 })).toBe(false);
    expect(shadowReady({ total: 30, documents: 0, worse: 0, failed: 1 })).toBe(false);
  });
});

describe('the prints of the real invoices (SPE F3c)', () => {
  beforeAll(() => registerExcisePerception());

  it.each([
    ['SdI', () => groupsSdiPages(), 'fatturapa_sdi.v1'],
    ['SdI, short pages', () => groupsSdiPages(4), 'fatturapa_sdi.v1'],
    ['AssoSoftware', () => groupsAssoPages(), 'assosoftware.v1'],
    ['AssoSoftware, articles across pages', () => groupsAssoPages(true), 'assosoftware.v1'],
  ])('older form, %s: plate, date and time from the row before', (_name, pages, layoutId) => {
    const docs = read(pages());
    expect(docs).toHaveLength(1);
    expect(docs[0].meta?.layoutId).toBe(layoutId);
    expect(header(docs[0])).toEqual(GROUPS_HEADER);
    expect(rows(docs[0])).toEqual(expected);
    // Only the plate of the farm machine is for a person (decision 3a).
    expect(blocking(docs[0])).toEqual(['PLATE_FORMAT']);
  });

  it('the row the plate was read from is in the evidence', () => {
    const line = read(groupsSdiPages())[0].lines![1];
    expect(line.refuelDate.evidence.some((e) => e.text?.includes('Erogazione del 04/10/24'))).toBe(
      true,
    );
  });

  it('never guesses a plate: none after a contribution, nor after a label without one', () => {
    const change = (from: string, to: string) =>
      groupsSdiPages(1000).map((p) => {
        expect(p).toContain(from);
        return p.replace(from, to);
      });
    // The heading of the second vehicle has lost its label and plate.
    const lost = read(change('- EF456GH Erogazione', 'Erogazione'))[0].lines!;
    expect(lost.filter((l) => l.product.value === 'ADBLUE').map((l) => l.plate.value)).toEqual([
      null,
      null,
    ]);
    // A label that is not a plate opens a new group with none, not the one of the vehicle before.
    const label = read(change('- EF456GH Erogazione', 'TANICA Erogazione'))[0].lines!;
    expect(label.filter((l) => l.product.value === 'ADBLUE').map((l) => l.plate.value)).toEqual([
      null,
      null,
    ]);
    // A product with no refuelling of its own.
    const own = read(change('Erogazione del 04/10/24 - Ore 07:45 - Km 9', 'Nota'))[0];
    expect(own.lines![1]).toMatchObject({ plate: { value: null }, refuelDate: { value: null } });
    expect(blocking(own)).toEqual(expect.arrayContaining(['PLATE_MISSING', 'DATE_MISSING']));
  });

  it('newer form: the card on three lines, the product broken before the date, one litre', () => {
    const [doc] = read(cardAssoPages().pages);
    const diesel = doc.lines!.filter((l) => l.product.value === 'DIESEL');
    expect(diesel.map((l) => [l.plate.value, l.refuelDate.value, l.refuelTime.value])).toEqual([
      ['AB123CD', '2025-06-03', '11:02'],
      ['AB123CD', '2025-06-05', '07:45'],
    ]);
    expect([diesel[1].liters.value, diesel[1].price.value].map(Number)).toEqual([1.2, 1.699]);
  });

  it('petrol: in the totals and in its contribution, never as fuel to refund', () => {
    const { pages, petrol } = cardAssoPages();
    const [doc] = read(pages);
    const other = doc.lines!.filter((l) => l.product.value === 'OTHER');
    expect(other).toHaveLength(1);
    expect(Number(other[0].liters.value)).toBe(Number(petrol));
    expect(blocking(doc)).toEqual([]);
    // With other litres the contribution does not match, and a person looks at it.
    const wrong = read(pages.map((p) => p.replace('411,20', '421,20')))[0];
    expect(blocking(wrong)).toContain('FUEL_CONTRIBUTION');
  });

  it('an invoice of something else: its header is read, and it goes to a person', () => {
    const [doc] = read(feeAssoPages());
    expect(doc.data).toMatchObject({
      documentNumber: { value: 'S00000401' },
      documentDate: { value: '2026-01-15' },
      taxable: { value: '510.00' },
      vat: { value: '2.20' },
      total: { value: '512.20' },
    });
    expect(doc.lines).toEqual([]);
    expect(blocking(doc)).toContain('NO_FUEL_LINES');
  });
});
