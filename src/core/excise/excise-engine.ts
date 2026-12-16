import {
  checkRateTable,
  compareQuadri,
  Dec,
  EXCISE_PRODUCT_CLASSES,
  ExciseError,
  findRate,
  isIsoDate,
  quarterBounds,
  type ExciseProductClass,
  type ExciseRateTable,
} from './excise-rates.js';

/**
 * Fase ART-A1 (ART-32): the calculation of the quarterly refund of the excise on commercial diesel.
 * A pure function: no database, no AI, no clock. The same lines with the same version of the table
 * give the same result, whatever their order, and every number leads back to the lines it is made
 * of.
 *
 * - The quarter of a line is the day of the refuelling, never the date of the invoice.
 * - Its quadro comes from the table of that quarter, by class of product and by the day that counts:
 *   the refuelling, or for private pumps the day the fuel reached the pump (e-DAS), which may be in
 *   the previous quarter.
 * - Litres are added per vehicle and quadro; the refund is rounded (half up, two decimals) per
 *   vehicle and quadro by default, or per line.
 * - The limit of one litre per km is never applied by cutting: litres above the km are a blocking
 *   anomaly and a person decides. Without km the declaration stays a draft.
 * - Nothing is dropped in silence: every line left out has its reason, every doubt is an anomaly.
 */

export type ExciseProduct = ExciseProductClass | 'ADBLUE' | 'OTHER';

export type ExciseLine = {
  id: string;
  /** As read on the invoice: normalised here. */
  plate: string | null;
  product: ExciseProduct;
  /** Day of the refuelling (YYYY-MM-DD). */
  refuelDate: string;
  /** Private pumps: day the fuel reached the pump, from the e-DAS. */
  edasDate?: string | null;
  /** Litres as a decimal string (negative for a credit note). */
  liters: string;
  /** Which day sets the rate: the refuelling (road pumps) or the e-DAS (private pumps). */
  dateRule: 'REFUEL' | 'EDAS';
  /** Left out by a person, with the reason. */
  excludedReason?: string | null;
};

export type ExciseVehicle = {
  plate: string;
  euroClass?: number | null;
  maxMassKg?: number | null;
  /** Semi-trailer or trailer with its own engine and tank: hours instead of km. */
  special?: boolean;
  /** Periods of possession; none = the whole quarter. `to` null = still owned. */
  possession?: ReadonlyArray<{ from: string; to: string | null }>;
  /** Confirmed by a person: it overrides the check on Euro class and mass. */
  eligibility?: 'ELIGIBLE' | 'EXCLUDED' | null;
};

export type ExciseInput = {
  quarter: string;
  lines: ReadonlyArray<ExciseLine>;
  vehicles: ReadonlyArray<ExciseVehicle>;
  /** Km (or hours) per vehicle and quadro, as declared or confirmed. */
  kmByQuadro?: ReadonlyArray<{ plate: string; quadro: string; km: number }>;
  /** Km (or hours) of the whole quarter: end minus start reading. */
  kmTotals?: ReadonlyArray<{ plate: string; km: number }>;
};

export type ExciseRounding = 'VEHICLE_QUADRO' | 'LINE';

export type ExciseOptions = {
  rounding?: ExciseRounding;
  /** HVO stays out of the pilot: its lines are an anomaly until this is on. */
  hvoEnabled?: boolean;
};

export type ExciseAnomalyCode =
  | 'RATES_NOT_VERIFIED'
  | 'OUT_OF_QUARTER'
  | 'INVALID_LINE'
  | 'HVO_NOT_SUPPORTED'
  | 'PLATE_MISSING'
  | 'PLATE_FORMAT'
  | 'VEHICLE_UNKNOWN'
  | 'VEHICLE_TO_CONFIRM'
  | 'VEHICLE_EXCLUDED'
  | 'OUTSIDE_POSSESSION'
  | 'EDAS_DATE_MISSING'
  | 'EDAS_AFTER_REFUEL'
  | 'RATES_INCOMPLETE'
  | 'RATES_AMBIGUOUS'
  | 'NEGATIVE_LITERS'
  | 'KM_MISSING'
  | 'KM_TO_CONFIRM'
  | 'LITERS_OVER_KM';

export type ExciseAnomaly = {
  code: ExciseAnomalyCode;
  /** A blocking anomaly stops the approval of the declaration. */
  blocking: boolean;
  message: string;
  plate?: string;
  quadro?: string;
  lineIds: string[];
};

export type ExciseRow = {
  plate: string;
  quadro: string;
  liters: string;
  refundPer1000L: string;
  refund: string;
  km: number | null;
  kmSource: 'DECLARED' | 'PROPOSED' | null;
  special: boolean;
  possessionFrom: string;
  possessionTo: string;
  lineIds: string[];
};

export type ExciseResult = {
  quarter: string;
  rateTable: { quarter: string; version: number; verified: boolean };
  rounding: ExciseRounding;
  rows: ExciseRow[];
  byQuadro: Array<{ quadro: string; liters: string; refund: string }>;
  totals: { liters: string; refund: string };
  excluded: Array<{ lineId: string; reason: string }>;
  anomalies: ExciseAnomaly[];
  /** True when at least one anomaly is blocking. */
  blocked: boolean;
};

const LITERS = /^-?\d+(\.\d{1,3})?$/;
const ITALIAN_PLATE = /^[A-Z]{2}\d{3}[A-Z]{2}$/;

/** Upper case, without spaces, dots or dashes. */
export function normalizePlate(plate: string | null | undefined): string {
  return (plate ?? '').toUpperCase().replace(/[\s.\-_]/g, '');
}

const money = (d: Dec): string => d.toDecimalPlaces(2, Dec.ROUND_HALF_UP).toFixed(2);
const liters = (d: Dec): string => d.toFixed(Math.max(2, d.decimalPlaces()));
const refundOf = (l: Dec, per1000: string): Dec => l.times(per1000).dividedBy(1000);

export function calculateRefund(
  input: ExciseInput,
  table: ExciseRateTable,
  options: ExciseOptions = {},
): ExciseResult {
  const rounding = options.rounding ?? 'VEHICLE_QUADRO';
  if (table.quarter !== input.quarter) {
    throw new ExciseError(
      `La tabella aliquote è del ${table.quarter}, la dichiarazione del ${input.quarter}.`,
      'RATES_WRONG_QUARTER',
    );
  }
  const problems = checkRateTable(table);
  if (problems.length > 0) {
    throw new ExciseError(`Tabella aliquote non valida: ${problems.join(' ')}`, 'RATES_INVALID');
  }
  const { start, end } = quarterBounds(input.quarter);

  const anomalies: ExciseAnomaly[] = [];
  const excluded: Array<{ lineId: string; reason: string }> = [];
  const anomaly = (a: Omit<ExciseAnomaly, 'lineIds'> & { lineIds?: string[] }) =>
    anomalies.push({ ...a, lineIds: a.lineIds ?? [] });
  const exclude = (lineId: string, reason: string) => excluded.push({ lineId, reason });

  if (!table.verified) {
    anomaly({
      code: 'RATES_NOT_VERIFIED',
      blocking: false,
      message: `Le aliquote del ${table.quarter} non sono ancora verificate sull’informativa ufficiale ADM.`,
    });
  }

  const vehicles = new Map<string, ExciseVehicle>();
  for (const v of input.vehicles) vehicles.set(normalizePlate(v.plate), v);

  // Vehicle checks are reported once per vehicle, with all its lines.
  const vehicleIssues = new Map<
    string,
    { code: ExciseAnomalyCode; message: string; blocking: boolean; lineIds: string[] }
  >();
  const vehicleIssue = (
    plate: string,
    code: ExciseAnomalyCode,
    blocking: boolean,
    message: string,
    lineId: string,
  ) => {
    const key = `${code}|${plate}`;
    const seen = vehicleIssues.get(key);
    if (seen) seen.lineIds.push(lineId);
    else vehicleIssues.set(key, { code, message, blocking, lineIds: [lineId] });
  };

  type Taken = {
    line: ExciseLine;
    plate: string;
    quadro: string;
    refundPer1000L: string;
    liters: Dec;
  };
  const taken: Taken[] = [];

  for (const line of input.lines) {
    if (line.product === 'ADBLUE' || line.product === 'OTHER') {
      exclude(line.id, line.product === 'ADBLUE' ? 'AdBlue: non è gasolio.' : 'Non è gasolio.');
      continue;
    }
    if (!EXCISE_PRODUCT_CLASSES.includes(line.product)) {
      exclude(line.id, 'Prodotto sconosciuto.');
      anomaly({
        code: 'INVALID_LINE',
        blocking: true,
        message: 'Riga con un prodotto sconosciuto.',
        lineIds: [line.id],
      });
      continue;
    }
    if (
      !isIsoDate(line.refuelDate) ||
      typeof line.liters !== 'string' ||
      !LITERS.test(line.liters)
    ) {
      exclude(line.id, 'Data o litri non validi.');
      anomaly({
        code: 'INVALID_LINE',
        blocking: true,
        message: 'Riga con data o litri non validi.',
        lineIds: [line.id],
      });
      continue;
    }
    if (line.excludedReason) {
      exclude(line.id, line.excludedReason);
      continue;
    }
    if (line.refuelDate < start || line.refuelDate > end) {
      exclude(line.id, `Rifornimento del ${line.refuelDate}: fuori dal ${input.quarter}.`);
      anomaly({
        code: 'OUT_OF_QUARTER',
        blocking: false,
        message: `Rifornimento del ${line.refuelDate}: va nella dichiarazione del suo trimestre.`,
        lineIds: [line.id],
      });
      continue;
    }
    if (line.product !== 'DIESEL' && !options.hvoEnabled) {
      exclude(line.id, 'HVO: non ancora gestito.');
      anomaly({
        code: 'HVO_NOT_SUPPORTED',
        blocking: true,
        message: 'Rifornimento di HVO: il calcolo dell’HVO non è ancora attivo, serve l’ufficio.',
        lineIds: [line.id],
      });
      continue;
    }
    const plate = normalizePlate(line.plate);
    if (!plate) {
      exclude(line.id, 'Targa mancante.');
      anomaly({
        code: 'PLATE_MISSING',
        blocking: true,
        message: 'Rifornimento senza targa: la targa è obbligatoria in fattura.',
        lineIds: [line.id],
      });
      continue;
    }
    if (!ITALIAN_PLATE.test(plate)) {
      vehicleIssue(
        plate,
        'PLATE_FORMAT',
        true,
        `Targa «${plate}» in un formato da controllare.`,
        line.id,
      );
    }

    const vehicle = vehicles.get(plate);
    if (!vehicle) {
      vehicleIssue(
        plate,
        'VEHICLE_UNKNOWN',
        true,
        `Mezzo ${plate} non in anagrafica: da confermare.`,
        line.id,
      );
    } else {
      const possession = vehicle.possession ?? [];
      if (
        possession.length > 0 &&
        !possession.some(
          (p) => p.from <= line.refuelDate && (p.to === null || line.refuelDate <= p.to),
        )
      ) {
        exclude(
          line.id,
          `Il ${line.refuelDate} il mezzo ${plate} non era in possesso dell’impresa.`,
        );
        vehicleIssue(
          plate,
          'OUTSIDE_POSSESSION',
          true,
          `Rifornimenti del mezzo ${plate} fuori dal periodo di possesso.`,
          line.id,
        );
        continue;
      }
      const eligibility = vehicleEligibility(vehicle);
      if (eligibility.excluded) {
        exclude(line.id, eligibility.excluded);
        vehicleIssue(
          plate,
          'VEHICLE_EXCLUDED',
          false,
          `Mezzo ${plate} escluso: ${eligibility.excluded}`,
          line.id,
        );
        continue;
      }
      if (eligibility.toConfirm) {
        vehicleIssue(
          plate,
          'VEHICLE_TO_CONFIRM',
          true,
          `Mezzo ${plate}: ${eligibility.toConfirm}`,
          line.id,
        );
      }
    }

    let day = line.refuelDate;
    if (line.dateRule === 'EDAS') {
      if (!line.edasDate || !isIsoDate(line.edasDate)) {
        exclude(line.id, 'Manca la data dell’e-DAS.');
        anomaly({
          code: 'EDAS_DATE_MISSING',
          blocking: true,
          message:
            'Impianto privato: serve la data di arrivo del gasolio (e-DAS) per scegliere l’aliquota.',
          plate,
          lineIds: [line.id],
        });
        continue;
      }
      if (line.edasDate > line.refuelDate) {
        exclude(line.id, 'Data dell’e-DAS successiva al rifornimento.');
        anomaly({
          code: 'EDAS_AFTER_REFUEL',
          blocking: true,
          message: `L’e-DAS del ${line.edasDate} è dopo il rifornimento del ${line.refuelDate}.`,
          plate,
          lineIds: [line.id],
        });
        continue;
      }
      day = line.edasDate;
    }

    const rate = findRate(table, line.product, day);
    if ('missing' in rate) {
      exclude(line.id, `Nessuna aliquota per il ${day}.`);
      anomaly({
        code: rate.missing === 'NONE' ? 'RATES_INCOMPLETE' : 'RATES_AMBIGUOUS',
        blocking: true,
        message:
          rate.missing === 'NONE'
            ? `La tabella aliquote del ${table.quarter} non copre il ${day}.`
            : `La tabella aliquote del ${table.quarter} ha più aliquote per il ${day}.`,
        plate,
        lineIds: [line.id],
      });
      continue;
    }
    taken.push({
      line,
      plate,
      quadro: rate.row.quadro,
      refundPer1000L: rate.row.refundPer1000L,
      liters: new Dec(line.liters),
    });
  }

  for (const [key, issue] of vehicleIssues) {
    anomaly({
      code: issue.code,
      blocking: issue.blocking,
      message: issue.message,
      plate: key.slice(issue.code.length + 1),
      lineIds: issue.lineIds,
    });
  }

  // --- rows per vehicle and quadro ---------------------------------------------------------------
  const groups = new Map<string, Taken[]>();
  for (const t of taken) {
    const key = `${t.plate}|${t.quadro}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }

  const rows: ExciseRow[] = [];
  for (const group of groups.values()) {
    const { plate, quadro, refundPer1000L } = group[0];
    const sum = group.reduce((s, t) => s.plus(t.liters), new Dec(0));
    const refund =
      rounding === 'LINE'
        ? group.reduce(
            (s, t) =>
              s.plus(refundOf(t.liters, refundPer1000L).toDecimalPlaces(2, Dec.ROUND_HALF_UP)),
            new Dec(0),
          )
        : refundOf(sum, refundPer1000L);
    const vehicle = vehicles.get(plate);
    const possession = possessionWithin(vehicle, start, end);
    rows.push({
      plate,
      quadro,
      liters: liters(sum),
      refundPer1000L,
      refund: money(refund),
      km: null,
      kmSource: null,
      special: vehicle?.special === true,
      possessionFrom: possession.from,
      possessionTo: possession.to,
      lineIds: group.map((t) => t.line.id).sort(),
    });
    if (sum.isNegative()) {
      anomaly({
        code: 'NEGATIVE_LITERS',
        blocking: true,
        message: `Mezzo ${plate}, quadro ${quadro}: le note di credito superano i rifornimenti.`,
        plate,
        quadro,
        lineIds: group.map((t) => t.line.id),
      });
    }
  }
  rows.sort((a, b) => compareQuadri(a.quadro, b.quadro) || a.plate.localeCompare(b.plate));

  // --- km ----------------------------------------------------------------------------------------
  const declared = new Map<string, number>();
  for (const k of input.kmByQuadro ?? []) {
    checkKm(k.km);
    declared.set(`${normalizePlate(k.plate)}|${k.quadro}`, k.km);
  }
  const totals = new Map<string, number>();
  for (const k of input.kmTotals ?? []) {
    checkKm(k.km);
    totals.set(normalizePlate(k.plate), k.km);
  }
  const plates = [...new Set(rows.map((r) => r.plate))].sort();
  for (const plate of plates) {
    const own = rows.filter((r) => r.plate === plate);
    const unit = own[0].special ? 'ore' : 'km';
    if (own.every((r) => declared.has(`${plate}|${r.quadro}`))) {
      for (const r of own) {
        r.km = declared.get(`${plate}|${r.quadro}`) ?? null;
        r.kmSource = 'DECLARED';
      }
    } else if (totals.has(plate)) {
      const shares = splitByLiters(
        totals.get(plate) ?? 0,
        own.map((r) => new Dec(r.liters)),
      );
      own.forEach((r, i) => {
        r.km = shares[i];
        r.kmSource = 'PROPOSED';
      });
      anomaly({
        code: 'KM_TO_CONFIRM',
        blocking: true,
        message: `Mezzo ${plate}: ${unit} ripartiti per quadro in proporzione ai litri, da confermare.`,
        plate,
        lineIds: [],
      });
    } else {
      anomaly({
        code: 'KM_MISSING',
        blocking: true,
        message: `Mezzo ${plate}: mancano i ${unit} percorsi nel trimestre.`,
        plate,
        lineIds: [],
      });
    }
    for (const r of own) {
      if (r.km !== null && new Dec(r.liters).greaterThan(r.km)) {
        anomaly({
          code: 'LITERS_OVER_KM',
          blocking: true,
          message: `Mezzo ${plate}, quadro ${r.quadro}: ${r.liters} litri per ${r.km} ${unit}, oltre il limite di 1 litro per ${unit === 'ore' ? 'ora' : 'km'}.`,
          plate,
          quadro: r.quadro,
          lineIds: r.lineIds,
        });
      }
    }
  }

  // --- totals ------------------------------------------------------------------------------------
  const byQuadro = new Map<string, { liters: Dec; refund: Dec }>();
  for (const r of rows) {
    const q = byQuadro.get(r.quadro) ?? { liters: new Dec(0), refund: new Dec(0) };
    byQuadro.set(r.quadro, { liters: q.liters.plus(r.liters), refund: q.refund.plus(r.refund) });
  }
  const totalLiters = rows.reduce((s, r) => s.plus(r.liters), new Dec(0));
  const totalRefund = rows.reduce((s, r) => s.plus(r.refund), new Dec(0));

  for (const a of anomalies) a.lineIds.sort();
  anomalies.sort(
    (a, b) =>
      a.code.localeCompare(b.code) ||
      (a.plate ?? '').localeCompare(b.plate ?? '') ||
      compareQuadri(a.quadro ?? '', b.quadro ?? '') ||
      a.lineIds.join().localeCompare(b.lineIds.join()),
  );
  excluded.sort((a, b) => a.lineId.localeCompare(b.lineId));

  return {
    quarter: input.quarter,
    rateTable: { quarter: table.quarter, version: table.version, verified: table.verified },
    rounding,
    rows,
    byQuadro: [...byQuadro.entries()]
      .sort(([a], [b]) => compareQuadri(a, b))
      .map(([quadro, q]) => ({ quadro, liters: liters(q.liters), refund: money(q.refund) })),
    totals: { liters: liters(totalLiters), refund: money(totalRefund) },
    excluded,
    anomalies,
    blocked: anomalies.some((a) => a.blocking),
  };
}

/** Euro 4 or lower and under 7,5 t are excluded (informativa ADM, par. IV). */
/** Whether a vehicle counts: the office decision first, then Euro class, mass and special kind. */
export function vehicleEligibility(v: ExciseVehicle): { excluded?: string; toConfirm?: string } {
  if (v.eligibility === 'EXCLUDED') return { excluded: 'escluso dall’ufficio.' };
  if (v.eligibility === 'ELIGIBLE') return {};
  if (v.special) return { toConfirm: 'mezzo speciale, ammissibilità da confermare.' };
  if (typeof v.euroClass === 'number' && v.euroClass <= 4) {
    return { excluded: `classe Euro ${v.euroClass} (ammessi solo Euro 5 e superiori).` };
  }
  if (typeof v.maxMassKg === 'number' && v.maxMassKg < 7500) {
    return { excluded: 'massa complessiva inferiore a 7,5 t.' };
  }
  if (typeof v.euroClass !== 'number' || typeof v.maxMassKg !== 'number') {
    return { toConfirm: 'mancano classe Euro o massa complessiva.' };
  }
  return {};
}

/** The possession dates of the declaration: the quarter, narrowed by the periods if any. */
function possessionWithin(v: ExciseVehicle | undefined, start: string, end: string) {
  const periods = (v?.possession ?? []).filter(
    (p) => p.from <= end && (p.to === null || p.to >= start),
  );
  if (periods.length === 0) return { from: start, to: end };
  const from = periods.reduce((m, p) => (p.from < m ? p.from : m), periods[0].from);
  const to = periods.some((p) => p.to === null)
    ? end
    : periods.reduce((m, p) => ((p.to ?? end) > m ? (p.to ?? end) : m), periods[0].to ?? end);
  return { from: from < start ? start : from, to: to > end ? end : to };
}

function checkKm(km: number) {
  if (!Number.isInteger(km) || km < 0) {
    throw new ExciseError(`Km non validi: ${km}.`, 'KM_INVALID');
  }
}

/** Whole km split in proportion to the litres; the remainders go to the largest fractions. */
export function splitByLiters(total: number, parts: Dec[]): number[] {
  const sum = parts.reduce((s, p) => s.plus(p.isNegative() ? 0 : p), new Dec(0));
  if (sum.isZero()) return parts.map((_, i) => (i === 0 ? total : 0));
  const exact = parts.map((p) => new Dec(total).times(p.isNegative() ? 0 : p).dividedBy(sum));
  const floors = exact.map((e) => e.floor().toNumber());
  let left = total - floors.reduce((s, f) => s + f, 0);
  const order = exact
    .map((e, i) => ({ i, frac: e.minus(e.floor()) }))
    .sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i] += 1;
    left -= 1;
  }
  return floors;
}
