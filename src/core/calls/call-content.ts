import { isItalianRegion } from '../../modules/italian-regions.js';
import {
  PAC_FACTS,
  PAC_OPS_BY_TYPE,
  parseCondition,
  type ConditionNode,
  type FactDefinition,
} from '../pac/pac-rule-engine.js';

/**
 * Fase 7A-1 (AGR-11): what a version of a call for grants says, checked before it is saved. The
 * requirements are the text of the official source; when one can be written as a condition on the
 * data of the company (profile, land, region), the same three-valued engine of the CAP rules says
 * whether a company meets it, else it stays «da verificare». Never a statement of eligibility.
 */

export class CallError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'CALL_INVALID',
  ) {
    super(message);
    this.name = 'CallError';
  }
}

/** The modules of the companies a call can be for. */
export const CALL_SECTORS = ['agri', 'artisan'] as const;
export type CallSector = (typeof CALL_SECTORS)[number];

export const CALL_SECTOR_LABELS: Record<CallSector, string> = {
  agri: 'Agricoltura',
  artisan: 'Artigianato',
};

/** The facts a requirement may read: those of the company, never those of a CAP campaign. */
export const CALL_FACTS: readonly FactDefinition[] = PAC_FACTS.filter(
  (f) => !f.id.startsWith('campaign.'),
);

export const CALL_OPS_BY_TYPE = PAC_OPS_BY_TYPE;

export type CallRequirement = { id: string; text: string; condition: ConditionNode | null };
export type CallExpenseCategory = { key: string; label: string };
export type CallDocument = { key: string; label: string; required: boolean };

export type CallContent = {
  title: string;
  funder: string;
  summary: string;
  region: string | null;
  sectors: CallSector[];
  opensOn: string | null;
  closesOn: string | null;
  totalBudget: string | null;
  ratePercent: string | null;
  maxGrant: string | null;
  expenseCategories: CallExpenseCategory[];
  documents: CallDocument[];
  requirements: CallRequirement[];
  sourceUrl: string;
};

const MAX_ITEMS = 40;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown, what: string, max: number, required = false): string {
  if (value === undefined || value === null) {
    if (required) throw new CallError(`Manca ${what}`);
    return '';
  }
  if (typeof value !== 'string') throw new CallError(`${what} non valido`);
  const t = value.trim();
  if (required && t.length === 0) throw new CallError(`Manca ${what}`);
  if (t.length > max) throw new CallError(`${what}: al massimo ${max} caratteri`);
  return t;
}

function day(value: unknown, what: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !DAY.test(value) || Number.isNaN(Date.parse(value))) {
    throw new CallError(`${what}: data non valida`);
  }
  return value;
}

/** An amount in euro (or a percentage), exact to the cent: kept as text, never as a float. */
export function parseAmount(value: unknown, what: string, max: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  const raw = typeof value === 'number' ? String(value) : value;
  if (typeof raw !== 'string') throw new CallError(`${what} non valido`);
  // «12.500,50» (Italian, dots for thousands) or «12500.50».
  const trimmed = raw.trim();
  const t = trimmed.includes(',') ? trimmed.replace(/\./g, '').replace(',', '.') : trimmed;
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(t)) {
    throw new CallError(`${what}: un importo con al massimo due decimali`);
  }
  if (Number(t) > max) throw new CallError(`${what}: valore troppo alto`);
  return Number(t).toFixed(2);
}

function key(label: string, used: Set<string>): string {
  const base =
    label
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40) || 'voce';
  let k = base;
  for (let i = 2; used.has(k); i += 1) k = `${base}_${i}`;
  used.add(k);
  return k;
}

function list(value: unknown, what: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new CallError(`${what} non valido`);
  if (value.length > MAX_ITEMS) throw new CallError(`${what}: al massimo ${MAX_ITEMS} voci`);
  return value;
}

/** A condition of a requirement: the facts of the company only. */
export function parseRequirementCondition(input: unknown): ConditionNode | null {
  if (input === undefined || input === null) return null;
  const node = parseCondition(input);
  const facts: string[] = [];
  const walk = (n: ConditionNode) => {
    if ('all' in n) n.all.forEach(walk);
    else if ('any' in n) n.any.forEach(walk);
    else if ('not' in n) walk(n.not);
    else facts.push(n.fact);
  };
  walk(node);
  const campaign = facts.find((f) => f.startsWith('campaign.'));
  if (campaign) {
    throw new CallError(
      'Un requisito di un bando legge solo i dati dell’azienda, non della campagna PAC',
    );
  }
  return node;
}

/** The content of a draft, as sent by a person: checked and normalized. */
export function parseCallContent(input: unknown): CallContent {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new CallError('Contenuto del bando non valido');
  }
  const b = input as Record<string, unknown>;
  const region = b.region === undefined || b.region === null || b.region === '' ? null : b.region;
  if (region !== null && !isItalianRegion(region)) throw new CallError('Regione non valida');
  const sectors = [...new Set(list(b.sectors, 'Settori'))];
  for (const s of sectors) {
    if (!(CALL_SECTORS as readonly unknown[]).includes(s))
      throw new CallError('Settore non valido');
  }
  const opensOn = day(b.opensOn, 'Apertura');
  const closesOn = day(b.closesOn, 'Chiusura');
  if (opensOn && closesOn && closesOn < opensOn) {
    throw new CallError('La chiusura non può precedere l’apertura');
  }
  const categoryKeys = new Set<string>();
  const expenseCategories = list(b.expenseCategories, 'Spese ammissibili').map((c) => {
    const label = text((c as { label?: unknown } | null)?.label, 'il nome della spesa', 160, true);
    return { key: key(label, categoryKeys), label };
  });
  const documentKeys = new Set<string>();
  const documents = list(b.documents, 'Documenti richiesti').map((d) => {
    const item = (d ?? {}) as { label?: unknown; required?: unknown };
    const label = text(item.label, 'il nome del documento', 160, true);
    return { key: key(label, documentKeys), label, required: item.required !== false };
  });
  const requirementIds = new Set<string>();
  const requirements = list(b.requirements, 'Requisiti').map((r) => {
    const item = (r ?? {}) as { text?: unknown; condition?: unknown };
    const t = text(item.text, 'il testo del requisito', 600, true);
    return {
      id: key(t, requirementIds),
      text: t,
      condition: parseRequirementCondition(item.condition),
    };
  });
  const sourceUrl = text(b.sourceUrl, 'l’indirizzo della fonte', 500);
  if (sourceUrl && !/^https:\/\/[^\s]+$/i.test(sourceUrl)) {
    throw new CallError('L’indirizzo della fonte deve iniziare con https://');
  }
  return {
    title: text(b.title, 'il titolo', 200, true),
    funder: text(b.funder, 'l’ente', 200),
    summary: text(b.summary, 'la descrizione', 4000),
    region: region,
    sectors: sectors as CallSector[],
    opensOn,
    closesOn,
    totalBudget: parseAmount(b.totalBudget, 'Dotazione', 9_999_999_999.99),
    ratePercent: parseAmount(b.ratePercent, 'Percentuale del contributo', 100),
    maxGrant: parseAmount(b.maxGrant, 'Contributo massimo', 9_999_999_999.99),
    expenseCategories,
    documents,
    requirements,
    sourceUrl,
  };
}

/** What is still missing to publish a version: empty when it can be published. */
export function missingToPublish(v: {
  title: string;
  sectors: string[];
  closesOn: Date | null;
  requirements: unknown;
  sourceUrl: string;
  sourceStoragePath: string | null;
}): string[] {
  const missing: string[] = [];
  if (!v.title.trim()) missing.push('il titolo');
  if (v.sectors.length === 0) missing.push('il settore delle aziende');
  if (!v.closesOn) missing.push('la data di chiusura');
  if (!Array.isArray(v.requirements) || v.requirements.length === 0)
    missing.push('almeno un requisito');
  if (!v.sourceUrl) missing.push('l’indirizzo della fonte ufficiale');
  if (!v.sourceStoragePath) missing.push('il documento ufficiale del bando (PDF)');
  return missing;
}
