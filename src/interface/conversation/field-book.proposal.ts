import { sameText } from '../../core/land/field-book-link.js';

import {
  askedFields,
  daySaid,
  italianDay,
  named,
  normal,
  number,
  numberProblem,
  parseAmount,
  parseArea,
  parseDay,
  parseSpokenNumber,
  wholeAmount,
} from './field-book.parse.js';

import type { FieldBookChoice, FieldBookOptions } from './field-book.flow.js';
import type { ProposedValue } from '../../ai/field-book/field-book-extractor.js';
import type { SectorRecordKind } from '../../modules/sector-records.js';

/**
 * Fase 4E-2: what the AI proposed becomes fields of the entry only through fixed rules, the same
 * as an answer written in chat:
 * - below the confidence threshold a value is not proposed (the chat asks it);
 * - plots, operators and machines only when the name matches exactly one of the company's;
 * - a product only when it is found in the catalog, by its registration number or by its name,
 *   once (otherwise the chat asks it, and the person chooses);
 * - days, numbers and quantities read as in the chat: never a day after today, a quantity only
 *   with one of the units of the kind, within the limits of the field.
 */

export const MIN_CONFIDENCE = 0.7;

export type SettledField = {
  key: string;
  /** What goes to the service: the field and, when matched, the id of plot, product… */
  data: Record<string, unknown>;
  shown: string;
  confidence: number;
};

type ProductFound = FieldBookChoice & { registrationNumber: string | null };

const WHOLE_PLOT = /^tutto(?: l'appezzamento)?/i;

function unique<T>(list: readonly T[], match: (item: T) => boolean): T | null {
  const found = list.filter(match);
  return found.length === 1 ? found[0] : null;
}

/**
 * What the AI left out of a sentence, by fixed rules: «per ettaro» after a quantity (without it, a
 * dose would become a total), «circa», and the day when the sentence says only one.
 */
export function completeFromSentence(
  kind: SectorRecordKind,
  values: readonly ProposedValue[],
  sentence: string,
): ProposedValue[] {
  const completed = values.flatMap((v) => {
    if (kind.units?.[v.field] === undefined) return [v];
    const text = wholeAmount(v.text, sentence);
    return text === null ? [] : [{ ...v, text }];
  });
  const day = daySaid(sentence);
  const key = kind.dateField;
  if (!day || !key) return completed;
  const said = completed.find((v) => v.field === key);
  if (!said) return [...completed, { field: key, text: day, confidence: 0.9 }];
  // «ieri» copied from «l'altro ieri».
  return completed.map((v) =>
    v === said && normal(day) !== normal(v.text) && normal(day).includes(normal(v.text))
      ? { ...v, text: day }
      : v,
  );
}

export async function settleProposal(input: {
  kind: SectorRecordKind;
  options: FieldBookOptions;
  values: readonly ProposedValue[];
  today: string;
  /** The plot already chosen, for the crops of the plan and «tutto l'appezzamento». */
  plotId?: string;
  /** Fields the person answered: a proposal never replaces them. */
  answered: ReadonlySet<string>;
  products: (query: string) => Promise<ProductFound[]>;
}): Promise<SettledField[]> {
  const { kind, options, today } = input;
  const sure = new Map<string, ProposedValue>();
  for (const v of input.values) {
    if (v.confidence >= MIN_CONFIDENCE) sure.set(v.field, v);
  }
  const settled: SettledField[] = [];
  let plotId = input.plotId;

  for (const field of askedFields(kind)) {
    if (input.answered.has(field.key)) continue;
    const v = sure.get(field.key);
    const text = v?.text.trim() ?? '';
    const confidence = v?.confidence ?? 0;

    if (field.key === 'product' && kind.productLink) {
      const found = await productOf(sure, input.products);
      if (found) {
        const reg = found.registrationNumber;
        settled.push({
          key: 'product',
          data: { product: found.name, productId: found.id },
          shown: reg
            ? `${found.name} (reg. ${reg}) (dal catalogo)`
            : `${found.name} (dal catalogo)`,
          confidence: found.confidence,
        });
      }
      continue;
    }
    if (!v || !text) continue;

    if (field.key === 'plot' && kind.plotLink && options.plots.length > 0) {
      const plot = named(options.plots, text);
      if (!plot) continue;
      plotId = plot.id;
      settled.push({
        key: 'plot',
        data: { plot: plot.name, plotId: plot.id },
        shown: plot.name,
        confidence,
      });
      continue;
    }

    if (field.key === 'crop') {
      const plot = options.plots.find((p) => p.id === plotId);
      const planned = plot?.crops[today.slice(0, 4)] ?? [];
      const crop = unique(planned, (c) => sameText(c, text)) ?? text;
      if (crop.length > (field.maxLength ?? 300)) continue;
      settled.push({ key: 'crop', data: { crop }, shown: crop, confidence });
      continue;
    }

    if (field.type === 'date') {
      const day = parseDay(text, today);
      if (!day || (kind.pastOnly && day > today)) continue;
      settled.push({
        key: field.key,
        data: { [field.key]: day },
        shown: italianDay(day),
        confidence,
      });
      continue;
    }

    if (kind.registryLink && (field.key === 'operator' || field.key === 'equipment')) {
      const list = field.key === 'operator' ? options.operators : options.equipment;
      if (list.length > 0) {
        const found = named(list, text);
        if (!found) continue;
        settled.push({
          key: field.key,
          data: { [field.key]: found.name, [`${field.key}Id`]: found.id },
          shown: found.name,
          confidence,
        });
        continue;
      }
    }

    if (field.type === 'choice') {
      const t = normal(text);
      const option = field.options?.find((o) => normal(o.label) === t || o.value === t);
      if (!option) continue;
      settled.push({
        key: field.key,
        data: { [field.key]: option.value },
        shown: option.label,
        confidence,
      });
      continue;
    }

    if (field.type === 'number') {
      const unitKey = kind.units?.[field.key];
      if (unitKey) {
        const unitField = kind.fields.find((f) => f.key === unitKey);
        const { value, unit } = parseAmount(
          text,
          (unitField?.options ?? []).map((o) => o.value),
        );
        // A quantity is proposed only with its unit: without it, the chat asks both.
        if (value === null || !unit || numberProblem(field, value)) continue;
        const unitLabel = unitField?.options?.find((o) => o.value === unit)?.label ?? unit;
        settled.push({
          key: field.key,
          data: { [field.key]: value, [unitKey]: unit },
          shown: `${number(value)} ${unitLabel}`,
          confidence,
        });
        continue;
      }
      let value: number | null;
      if (field.key === 'area' && WHOLE_PLOT.test(text)) {
        const plot = options.plots.find((p) => p.id === plotId);
        value = plot && plot.area > 0 ? Math.round(plot.area) / 10_000 : null;
      } else {
        value = field.key === 'area' ? parseArea(text) : parseSpokenNumber(text);
      }
      if (value === null || numberProblem(field, value)) continue;
      settled.push({
        key: field.key,
        data: { [field.key]: value },
        shown: field.key === 'area' ? `${number(value)} ha` : number(value),
        confidence,
      });
      continue;
    }

    if (text.length > (field.maxLength ?? 300)) continue;
    settled.push({ key: field.key, data: { [field.key]: text }, shown: text, confidence });
  }
  return settled;
}

/** The product of the catalog: by its registration number, else by its name; once or not at all. */
async function productOf(
  sure: ReadonlyMap<string, ProposedValue>,
  products: (query: string) => Promise<ProductFound[]>,
): Promise<(ProductFound & { confidence: number }) | null> {
  const reg = sure.get('registrationNumber');
  const regNumber = reg?.text.match(/\d{3,}/)?.[0];
  if (reg && regNumber) {
    const found = unique(await products(regNumber), (p) => p.registrationNumber === regNumber);
    if (found) return { ...found, confidence: reg.confidence };
  }
  const name = sure.get('product');
  if (name && name.text.trim().length >= 2) {
    const found = unique(await products(name.text.trim()), (p) => sameText(p.name, name.text));
    if (found) return { ...found, confidence: name.confidence };
  }
  return null;
}
