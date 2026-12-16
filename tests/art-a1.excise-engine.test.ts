import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  calculateRefund,
  splitByLiters,
  type ExciseInput,
  type ExciseLine,
  type ExciseVehicle,
} from '../src/core/excise/excise-engine.js';
import {
  checkRateTable,
  Dec,
  quarterBounds,
  quarterOf,
  type ExciseRateTable,
} from '../src/core/excise/excise-rates.js';

/**
 * Fase ART-A1 (ART-32): the deterministic engine of the refund of the excise on commercial diesel.
 * Dati di prova: the invoice is anonymised, the rates are those of the ADM «informative».
 */

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/excise/${name}`, import.meta.url), 'utf8'));

const Q2 = fixture('rates-2026-q2.json') as ExciseRateTable;
const Q3 = fixture('rates-2026-q3.json') as ExciseRateTable;

type InvoiceFixture = {
  fattura: { imponibile_carburante_22: string; contributi_22: string; imponibile_totale: string };
  blocchi: Array<{
    scheda: string;
    targa: string;
    gasolio: Array<{ data: string; litri: string; prezzo: string; importo: string }>;
    adblue: Array<{ data: string; litri: string; prezzo: string; importo: string }>;
    contributo_carburante: { litri: string; importo: string };
    contributo_urea: { litri: string; importo: string };
  }>;
  atteso: {
    litri_gasolio_totali: string;
    per_targa_quadro: Array<{ targa: string; quadro: string; litri: string; rimborso: string }>;
    rimborso_totale: string;
  };
};
const invoice = fixture('invoice-savo-0001419.anon.json') as InvoiceFixture;

const invoiceLines = (): ExciseLine[] =>
  invoice.blocchi.flatMap((b) => [
    ...b.gasolio.map((g, i) => ({
      id: `${b.scheda}-G${String(i + 1).padStart(2, '0')}`,
      plate: b.targa,
      product: 'DIESEL' as const,
      refuelDate: g.data,
      liters: g.litri,
      dateRule: 'REFUEL' as const,
    })),
    ...b.adblue.map((a, i) => ({
      id: `${b.scheda}-U${String(i + 1).padStart(2, '0')}`,
      plate: b.targa,
      product: 'ADBLUE' as const,
      refuelDate: a.data,
      liters: a.litri,
      dateRule: 'REFUEL' as const,
    })),
  ]);

const truck = (plate: string, extra: Partial<ExciseVehicle> = {}): ExciseVehicle => ({
  plate,
  euroClass: 6,
  maxMassKg: 44000,
  ...extra,
});

const invoiceInput = (extra: Partial<ExciseInput> = {}): ExciseInput => ({
  quarter: '2026-Q3',
  lines: invoiceLines(),
  vehicles: [truck('AA000AA'), truck('BB000BB')],
  ...extra,
});

const line = (over: Partial<ExciseLine> & { id: string; refuelDate: string }): ExciseLine => ({
  plate: 'AA000AA',
  product: 'DIESEL',
  liters: '100.00',
  dateRule: 'REFUEL',
  ...over,
});

const codes = (r: { anomalies: Array<{ code: string }> }) => r.anomalies.map((a) => a.code);

describe('ART-A1 — test 1: the sample invoice', () => {
  it('gives exactly the four amounts and 899,95 € with the table of the 3rd quarter', () => {
    const r = calculateRefund(invoiceInput(), Q3);
    expect(
      r.rows.map((x) => ({
        targa: x.plate,
        quadro: x.quadro,
        litri: x.liters,
        rimborso: x.refund,
      })),
    ).toEqual(invoice.atteso.per_targa_quadro);
    expect(r.totals).toEqual({
      liters: invoice.atteso.litri_gasolio_totali,
      refund: invoice.atteso.rimborso_totale,
    });
    expect(r.totals.refund).toBe('899.95');
    expect(r.byQuadro).toEqual([
      { quadro: 'A-1', liters: '664.92', refund: '146.07' },
      { quadro: 'A-2', liters: '2608.43', refund: '703.44' },
      { quadro: 'A-3', liters: '388.99', refund: '50.44' },
    ]);
  });

  it('leaves AdBlue out with its reason, and every row leads back to its lines', () => {
    const r = calculateRefund(invoiceInput(), Q3);
    expect(r.excluded).toHaveLength(6);
    expect(r.excluded.every((e) => e.reason.startsWith('AdBlue'))).toBe(true);
    const all = r.rows.flatMap((x) => x.lineIds).sort();
    expect(all).toEqual(
      invoiceLines()
        .filter((l) => l.product === 'DIESEL')
        .map((l) => l.id)
        .sort(),
    );
    expect(r.rows[0]).toMatchObject({
      plate: 'AA000AA',
      quadro: 'A-1',
      lineIds: ['470-G01', '470-G02'],
      possessionFrom: '2026-07-01',
      possessionTo: '2026-09-30',
    });
  });

  it('stays blocked without km, and warns that the 3rd quarter rates are not verified', () => {
    const r = calculateRefund(invoiceInput(), Q3);
    expect(r.blocked).toBe(true);
    expect(codes(r)).toEqual(['KM_MISSING', 'KM_MISSING', 'RATES_NOT_VERIFIED']);
    expect(r.anomalies.find((a) => a.code === 'RATES_NOT_VERIFIED')?.blocking).toBe(false);
    expect(r.rateTable).toEqual({ quarter: '2026-Q3', version: 1, verified: false });
  });

  it('passes the checks of the invoice itself (the six of the fixture)', () => {
    const sum = (xs: string[]) => xs.reduce((s, x) => s.plus(x), new Dec(0));
    let goods = new Dec(0);
    let contributions = new Dec(0);
    for (const b of invoice.blocchi) {
      for (const x of [...b.gasolio, ...b.adblue]) {
        expect(new Dec(x.litri).times(x.prezzo).minus(x.importo).abs().lte('0.01')).toBe(true);
      }
      expect(sum(b.gasolio.map((g) => g.litri)).equals(b.contributo_carburante.litri)).toBe(true);
      expect(sum(b.adblue.map((a) => a.litri)).equals(b.contributo_urea.litri)).toBe(true);
      goods = goods.plus(sum([...b.gasolio, ...b.adblue].map((x) => x.importo)));
      contributions = contributions
        .plus(b.contributo_carburante.importo)
        .plus(b.contributo_urea.importo);
    }
    expect(goods.equals(invoice.fattura.imponibile_carburante_22)).toBe(true);
    expect(contributions.equals(invoice.fattura.contributi_22)).toBe(true);
    expect(goods.plus(contributions).equals(invoice.fattura.imponibile_totale)).toBe(true);
  });

  it('can round per line instead (a parameter until ADM says how it rounds)', () => {
    const r = calculateRefund(invoiceInput(), Q3, { rounding: 'LINE' });
    expect(r.rounding).toBe('LINE');
    const expected = invoiceLines()
      .filter((l) => l.product === 'DIESEL')
      .reduce((s, l) => {
        const per =
          l.refuelDate <= '2026-07-03'
            ? '219.68'
            : l.refuelDate <= '2026-07-27'
              ? '269.68'
              : '129.68';
        return s.plus(
          new Dec(l.liters).times(per).dividedBy(1000).toDecimalPlaces(2, Dec.ROUND_HALF_UP),
        );
      }, new Dec(0));
    expect(r.totals.refund).toBe(expected.toFixed(2));
    expect(r.totals.liters).toBe('3662.34');
  });
});

describe('ART-A1 — test 2: the edges of the periods', () => {
  const cases: Array<[string, string]> = [
    ['2026-07-03', 'A-1'],
    ['2026-07-04', 'A-2'],
    ['2026-07-27', 'A-2'],
    ['2026-07-28', 'A-3'],
    ['2026-09-17', 'A-3'],
    ['2026-09-18', 'A-4'],
    ['2026-09-25', 'A-4'],
    ['2026-09-26', 'A-5'],
    ['2026-09-30', 'A-5'],
  ];
  it.each(cases)('a refuelling on %s goes in %s', (day, quadro) => {
    const r = calculateRefund(
      {
        quarter: '2026-Q3',
        lines: [line({ id: 'x', refuelDate: day })],
        vehicles: [truck('AA000AA')],
      },
      Q3,
    );
    expect(r.rows.map((x) => x.quadro)).toEqual([quadro]);
  });

  it('a refuelling outside the quarter is left out with an anomaly, never moved', () => {
    const r = calculateRefund(
      {
        quarter: '2026-Q3',
        lines: [
          line({ id: 'early', refuelDate: '2026-06-30' }),
          line({ id: 'late', refuelDate: '2026-10-01' }),
          line({ id: 'in', refuelDate: '2026-08-01' }),
        ],
        vehicles: [truck('AA000AA')],
      },
      Q3,
    );
    expect(r.rows.map((x) => x.lineIds)).toEqual([['in']]);
    expect(r.anomalies.filter((a) => a.code === 'OUT_OF_QUARTER').map((a) => a.lineIds)).toEqual([
      ['early'],
      ['late'],
    ]);
    expect(r.excluded.map((e) => e.lineId)).toEqual(['early', 'late']);
  });

  it('quarters and their days', () => {
    expect(quarterBounds('2026-Q1')).toEqual({ start: '2026-01-01', end: '2026-03-31' });
    expect(quarterBounds('2026-Q4')).toEqual({ start: '2026-10-01', end: '2026-12-31' });
    expect(quarterBounds('2028-Q1').end).toBe('2028-03-31');
    expect(quarterOf('2026-07-01')).toBe('2026-Q3');
    expect(quarterOf('2026-12-31')).toBe('2026-Q4');
  });

  it('refuses a table of another quarter', () => {
    expect(() => calculateRefund({ quarter: '2026-Q2', lines: [], vehicles: [] }, Q3)).toThrow(
      /2026-Q3/,
    );
  });
});

describe('ART-A1 — test 4: the table of the rates', () => {
  it('the tables of the 2nd (verified) and 3rd quarter are coherent', () => {
    expect(checkRateTable(Q2)).toEqual([]);
    expect(checkRateTable(Q3)).toEqual([]);
    expect(Q2.verified).toBe(true);
  });

  it('refuses a refund that is not the normal rate minus 403,22', () => {
    const bad = structuredClone(Q3);
    bad.rows[1].refundPer1000L = '269.69';
    expect(checkRateTable(bad).join()).toMatch(/non è l’accisa 672.90 meno/);
  });

  it('refuses a gap, an overlap and a row after the quarter', () => {
    const gap = structuredClone(Q3);
    gap.rows[1].from = '2026-07-05';
    expect(checkRateTable(gap).join()).toMatch(/nessuna aliquota dal 2026-07-04 al 2026-07-04/);

    const overlap = structuredClone(Q3);
    overlap.rows[1].from = '2026-07-03';
    expect(checkRateTable(overlap).join()).toMatch(/si sovrappongono/);

    const after = structuredClone(Q3);
    after.rows[4].to = '2026-10-02';
    expect(checkRateTable(after).join()).toMatch(/oltre la fine del trimestre/);

    const short = structuredClone(Q3);
    short.rows = short.rows.slice(0, 4);
    expect(checkRateTable(short).join()).toMatch(/dal 2026-09-26 al 2026-09-30/);
  });

  it('refuses floats, a quadro with two refunds, unknown classes, a table without diesel', () => {
    const float = structuredClone(Q3) as unknown as { rows: Array<Record<string, unknown>> };
    float.rows[0].refundPer1000L = 219.68;
    expect(checkRateTable(float as unknown as ExciseRateTable).join()).toMatch(
      /importi non validi/,
    );

    const twoRefunds = structuredClone(Q2);
    twoRefunds.rows[11].quadro = 'A-3';
    expect(checkRateTable(twoRefunds).join()).toMatch(/A-3 ha due rimborsi diversi/);

    const unknown = structuredClone(Q3) as unknown as { rows: Array<Record<string, unknown>> };
    unknown.rows[0].productClass = 'BENZINA';
    expect(checkRateTable(unknown as unknown as ExciseRateTable).join()).toMatch(
      /classe di prodotto sconosciuta/,
    );

    const noDiesel = structuredClone(Q2);
    noDiesel.rows = noDiesel.rows.filter((r) => r.productClass !== 'DIESEL');
    expect(checkRateTable(noDiesel).join()).toMatch(/Mancano le righe del gasolio/);
  });

  it('the engine refuses a table that is not coherent', () => {
    const bad = structuredClone(Q3);
    bad.rows[0].refundPer1000L = '1.00';
    expect(() => calculateRefund(invoiceInput(), bad)).toThrow(/Tabella aliquote non valida/);
  });
});

describe('ART-A1 — test 5: properties', () => {
  // A fixed pseudo-random sequence: the test is the same at every run.
  const shuffled = <T>(xs: T[], seed: number): T[] => {
    const out = [...xs];
    let s = seed;
    for (let i = out.length - 1; i > 0; i--) {
      s = (s * 1103515245 + 12345) % 2147483648;
      const j = s % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  it('the result does not depend on the order of the lines', () => {
    const base = calculateRefund(invoiceInput(), Q3);
    for (const seed of [1, 7, 42, 2026]) {
      const lines = shuffled(invoiceLines(), seed);
      expect(calculateRefund(invoiceInput({ lines }), Q3)).toEqual(base);
    }
  });

  it('the litres of the rows are the litres of the lines taken', () => {
    const r = calculateRefund(invoiceInput(), Q3);
    const taken = new Set(r.rows.flatMap((x) => x.lineIds));
    const fromLines = invoiceLines()
      .filter((l) => taken.has(l.id))
      .reduce((s, l) => s.plus(l.liters), new Dec(0));
    const fromRows = r.rows.reduce((s, x) => s.plus(x.liters), new Dec(0));
    expect(fromRows.equals(fromLines)).toBe(true);
    expect(fromRows.toFixed(2)).toBe(r.totals.liters);
  });
});

describe('ART-A1 — test 6: the limit of one litre per km', () => {
  it('litres above the km are a blocking anomaly, never cut', () => {
    const r = calculateRefund(
      invoiceInput({
        kmByQuadro: [
          { plate: 'AA000AA', quadro: 'A-1', km: 600 },
          { plate: 'AA000AA', quadro: 'A-2', km: 5000 },
          { plate: 'BB000BB', quadro: 'A-2', km: 2500 },
          { plate: 'BB000BB', quadro: 'A-3', km: 1000 },
        ],
      }),
      Q3,
    );
    expect(r.totals.refund).toBe('899.95');
    const over = r.anomalies.filter((a) => a.code === 'LITERS_OVER_KM');
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({ plate: 'AA000AA', quadro: 'A-1', blocking: true });
    expect(r.rows[0]).toMatchObject({ km: 600, kmSource: 'DECLARED', liters: '664.92' });
  });

  it('with the km of the quarter it proposes a split by litres, to be confirmed', () => {
    const r = calculateRefund(invoiceInput({ kmTotals: [{ plate: 'BB000BB', km: 4001 }] }), Q3);
    const bb = r.rows.filter((x) => x.plate === 'BB000BB');
    expect(bb.map((x) => x.km)).toEqual([2872, 1129]);
    expect(bb.every((x) => x.kmSource === 'PROPOSED')).toBe(true);
    expect(codes(r)).toContain('KM_TO_CONFIRM');
    expect(r.anomalies.find((a) => a.code === 'KM_MISSING')?.plate).toBe('AA000AA');
  });

  it('the split always adds up to the total', () => {
    const parts = ['664.92', '1618.43', '0.01'].map((x) => new Dec(x));
    for (const total of [0, 1, 2, 99, 1000, 12345]) {
      expect(splitByLiters(total, parts).reduce((s, x) => s + x, 0)).toBe(total);
    }
    expect(() =>
      calculateRefund(invoiceInput({ kmTotals: [{ plate: 'AA000AA', km: 12.5 }] }), Q3),
    ).toThrow(/Km non validi/);
  });

  it('a special vehicle speaks of hours', () => {
    const r = calculateRefund(
      {
        quarter: '2026-Q3',
        lines: [line({ id: 'x', refuelDate: '2026-08-01', plate: 'XA123BC' })],
        vehicles: [truck('XA123BC', { special: true, eligibility: 'ELIGIBLE' })],
        kmByQuadro: [{ plate: 'XA123BC', quadro: 'A-3', km: 50 }],
      },
      Q3,
    );
    expect(r.rows[0].special).toBe(true);
    expect(r.anomalies.find((a) => a.code === 'LITERS_OVER_KM')?.message).toMatch(/per 50 ore/);
  });
});

describe('ART-A1 — vehicles, private pumps, HVO', () => {
  const one = (over: Partial<ExciseLine>, vehicles: ExciseVehicle[] = [truck('AA000AA')]) =>
    calculateRefund(
      {
        quarter: '2026-Q3',
        lines: [line({ id: 'x', refuelDate: '2026-08-01', ...over })],
        vehicles,
      },
      Q3,
    );

  it('Euro 4 and vehicles under 7,5 t are left out', () => {
    const euro4 = one({}, [truck('AA000AA', { euroClass: 4 })]);
    expect(euro4.rows).toEqual([]);
    expect(euro4.excluded[0].reason).toMatch(/Euro 4/);
    const light = one({}, [truck('AA000AA', { maxMassKg: 7000 })]);
    expect(light.excluded[0].reason).toMatch(/7,5 t/);
    const confirmed = one({}, [truck('AA000AA', { euroClass: 4, eligibility: 'ELIGIBLE' })]);
    expect(confirmed.rows).toHaveLength(1);
  });

  it('an unknown vehicle is calculated but must be confirmed', () => {
    const r = one({ plate: 'zz 999 zz' }, []);
    expect(r.rows[0].plate).toBe('ZZ999ZZ');
    expect(r.anomalies.find((a) => a.code === 'VEHICLE_UNKNOWN')).toMatchObject({
      blocking: true,
      plate: 'ZZ999ZZ',
    });
    const noData = one({}, [{ plate: 'AA000AA' }]);
    expect(codes(noData)).toContain('VEHICLE_TO_CONFIRM');
  });

  it('a plate missing or in another format', () => {
    expect(codes(one({ plate: null }))).toContain('PLATE_MISSING');
    expect(codes(one({ plate: 'AB12345' }, [truck('AB12345')]))).toContain('PLATE_FORMAT');
  });

  it('possession: outside the periods is left out, the declaration shows the dates', () => {
    const vehicles = [truck('AA000AA', { possession: [{ from: '2026-08-15', to: null }] })];
    const before = one({ refuelDate: '2026-08-01' }, vehicles);
    expect(before.rows).toEqual([]);
    expect(codes(before)).toContain('OUTSIDE_POSSESSION');
    const after = one({ refuelDate: '2026-08-20' }, vehicles);
    expect(after.rows[0]).toMatchObject({
      possessionFrom: '2026-08-15',
      possessionTo: '2026-09-30',
    });
  });

  it('private pumps: the rate of the day of the e-DAS, even in the previous quarter', () => {
    const run = (edasDate: string | null) =>
      calculateRefund(
        {
          quarter: '2026-Q2',
          lines: [
            line({
              id: 'p',
              refuelDate: '2026-04-10',
              dateRule: 'EDAS',
              edasDate,
              liters: '1000.00',
            }),
          ],
          vehicles: [truck('AA000AA')],
        },
        Q2,
      );
    expect(run('2026-03-10').rows[0]).toMatchObject({ quadro: 'A-9', refund: '269.68' });
    expect(run('2026-03-25').rows[0]).toMatchObject({ quadro: 'A-1', refund: '69.68' });
    expect(run('2026-04-05').rows[0]).toMatchObject({ quadro: 'A-1' });
    expect(codes(run(null))).toContain('EDAS_DATE_MISSING');
    expect(codes(run('2025-12-20'))).toContain('RATES_INCOMPLETE');
    expect(codes(run('2026-04-11'))).toContain('EDAS_AFTER_REFUEL');
  });

  it('road pumps ignore the e-DAS date', () => {
    const r = calculateRefund(
      {
        quarter: '2026-Q2',
        lines: [line({ id: 'r', refuelDate: '2026-06-10', edasDate: '2026-03-01' })],
        vehicles: [truck('AA000AA')],
      },
      Q2,
    );
    expect(r.rows[0].quadro).toBe('A-3');
    expect(r.anomalies).toEqual([expect.objectContaining({ code: 'KM_MISSING' })]);
  });

  it('HVO stays out of the pilot unless turned on, then follows its own quadri', () => {
    const lines = [
      line({ id: 'u1', product: 'HVO_UNKNOWN', refuelDate: '2026-06-10', liters: '1000' }),
      line({ id: 'u2', product: 'HVO_UNKNOWN', refuelDate: '2026-05-01', liters: '1000' }),
      line({ id: 'c1', product: 'HVO_COMPLIANT', refuelDate: '2026-04-05', liters: '1000' }),
      line({ id: 'd1', product: 'DIESEL', refuelDate: '2026-05-01', liters: '1000' }),
    ];
    const input = { quarter: '2026-Q2', lines, vehicles: [truck('AA000AA')] };
    const off = calculateRefund(input, Q2);
    expect(off.anomalies.filter((a) => a.code === 'HVO_NOT_SUPPORTED')).toHaveLength(3);
    expect(off.rows.map((x) => x.quadro)).toEqual(['A-1']);

    const on = calculateRefund(input, Q2, { hvoEnabled: true });
    expect(on.rows.map((x) => [x.quadro, x.liters, x.refund])).toEqual(
      [
        ['A-1', '2000', '139.36'],
        ['A-4', '1000', '214.18'],
        ['A-8', '1000', '214.18'],
      ].map(([q, l, r]) => [q, new Dec(l).toFixed(2), r]),
    );
  });

  it('credit notes reduce the litres; more credit than fuel is blocking', () => {
    const r = calculateRefund(
      {
        quarter: '2026-Q3',
        lines: [
          line({ id: 'a', refuelDate: '2026-08-01', liters: '100.00' }),
          line({ id: 'b', refuelDate: '2026-08-02', liters: '-40.00' }),
        ],
        vehicles: [truck('AA000AA')],
      },
      Q3,
    );
    expect(r.rows[0]).toMatchObject({ liters: '60.00', refund: '7.78' });
    const neg = calculateRefund(
      {
        quarter: '2026-Q3',
        lines: [line({ id: 'b', refuelDate: '2026-08-02', liters: '-40.00' })],
        vehicles: [truck('AA000AA')],
      },
      Q3,
    );
    expect(codes(neg)).toContain('NEGATIVE_LITERS');
  });

  it('never takes a float or a broken date', () => {
    const r = one({ liters: '12,5' });
    expect(codes(r)).toContain('INVALID_LINE');
    expect(codes(one({ refuelDate: '2026-02-30' }))).toContain('INVALID_LINE');
  });

  it('a line left out by a person keeps its reason', () => {
    const r = one({ excludedReason: 'Rifornimento di un mezzo venduto.' });
    expect(r.excluded).toEqual([{ lineId: 'x', reason: 'Rifornimento di un mezzo venduto.' }]);
  });
});
