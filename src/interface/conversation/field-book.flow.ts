import { randomUUID } from 'node:crypto';

import { todayInRome } from '../../core/compliance/compliance.dates.js';
import { sameText } from '../../core/land/field-book-link.js';

import type { ConversationMemory } from './conversation.memory.js';
import type { Principal } from '../../core/authz/authorization.service.js';
import type { FieldDefinition } from '../../core/modules/module.contract.js';
import type { ChatChannel } from '../../core/sector/sector-records.service.js';
import type { SectorRecordKind } from '../../modules/sector-records.js';

/**
 * Fase 4E-1 (QD-10, WF-B): an entry of the field book written step by step in chat.
 *
 * - «🌾 Quaderno», or «nuovo trattamento», «irrigazione»…, starts it: the kind, the plot (from the
 *   company's plots), the crop (from the crop plan of the plot), the day, then the fields of the
 *   kind, each optional one with «Salta». A summary, then «Conferma e invia in revisione», «Salva
 *   come bozza» or «Annulla».
 * - Nothing is inferred: only what the person chooses or writes. A quantity without a clear unit
 *   asks for the unit; a product is searched in the catalog and chosen, or stays written by hand.
 * - The entry is saved by the same service as the dashboard and the Mini App: same checks,
 *   permissions, review (4B) and checks of the values (4D).
 * - Where the person is lives in the conversation memory, so it survives a restart; it expires
 *   after 30 minutes without answers. A confirmation sent twice saves the entry once.
 */

export const ENTRY_TTL_MS = 30 * 60_000;
const MAX_PRODUCTS = 5;
const MAX_TEXT = 300;

type Button = { label: string; answer: string };
type Reply = (
  text: string,
  options?: { buttons?: Button[]; webApp?: { label: string; url: string } },
) => Promise<unknown>;

export type FieldBookChoice = { id: string; name: string };
export type FieldBookPlot = FieldBookChoice & {
  /** Square metres today. */
  area: number;
  /** The crops of the plan on this plot, by campaign. */
  crops: Record<string, string[]>;
};

/** What the person can choose from, when they may write in the field book. */
export type FieldBookOptions = {
  kinds: readonly SectorRecordKind[];
  plots: readonly FieldBookPlot[];
  operators: readonly FieldBookChoice[];
  equipment: readonly FieldBookChoice[];
};

/** The field book as the chat sees it: a port, so the flow is tested without the database. */
export type FieldBookPort = {
  /** What the person may write, or null when they cannot write in the field book in chat. */
  options(actor: Principal): Promise<FieldBookOptions | null>;
  /** Products of the catalog for an entry of this kind, best first. */
  products(
    actor: Principal,
    kind: string,
    query: string,
  ): Promise<Array<FieldBookChoice & { registrationNumber: string | null }>>;
  /** Saves the entry; what the review says of it. */
  save(
    actor: Principal,
    input: { kind: string; data: Record<string, unknown>; draft: boolean; via: ChatChannel },
  ): Promise<{ title: string; state: string | null; reasons: string[] }>;
};

export type FieldBookContext = {
  actor: Principal;
  tenantName: string;
  via: ChatChannel;
  miniAppUrl?: string;
};

/** The entry in progress, as stored in the conversation memory. */
type EntryState = {
  v: 1;
  id: string;
  tenantId: string;
  kind: string | null;
  /** What is sent to the service: the fields, and the ids of plot, product, operator, equipment. */
  data: Record<string, unknown>;
  /** What the person sees in the summary, per field. */
  shown: Record<string, string>;
  /** Fields answered or skipped. */
  done: string[];
  /** A step within a field: writing a plot by hand, choosing a product, the unit of a quantity. */
  sub: 'text' | 'pick' | 'unit' | null;
  /** The products offered for the current step: the name, and the button with its number. */
  picks: Array<{ id: string; name: string; label: string }>;
  expiresAt: number;
};

const KIND_WORDS: Array<{ word: RegExp; kind: string }> = [
  { word: /^trattament/, kind: 'treatment' },
  { word: /^(concimazion|fertilizzazion)/, kind: 'fertilization' },
  { word: /^raccolt/, kind: 'harvest' },
  { word: /^(semin|trapiant)/, kind: 'sowing' },
  { word: /^lavorazion/, kind: 'tillage' },
  { word: /^irrigazion/, kind: 'irrigation' },
  { word: /^osservazion/, kind: 'observation' },
];

const START = /^(?:🌾\s*)?quaderno(?: di campagna)?[.!]?$/i;
const START_KIND =
  /^(?:nuov[oa]\s+|registra\s+(?:una?\s+)?)?(trattamento|concimazione|fertilizzazione|raccolta|semina|trapianto|lavorazione|irrigazione|osservazione)[.!]?$/i;

/** «quaderno» starts an entry; «nuovo trattamento» an entry of that kind. Null otherwise. */
export function fieldBookStart(text: string): { kind: string | null } | null {
  const t = text.trim();
  if (START.test(t)) return { kind: null };
  const m = START_KIND.exec(t);
  if (!m) return null;
  const word = m[1].toLowerCase();
  return { kind: KIND_WORDS.find((k) => k.word.test(word))?.kind ?? null };
}

const CANCEL = /^(?:❌\s*)?annulla[.!]?$/i;
const SKIP = /^(?:⏭️?\s*)?salta[.!]?$/i;
const CONFIRM = /^(?:✅\s*)?conferma(?: e invia in revisione)?[.!]?$/i;
const DRAFT = /^(?:📝\s*)?salva come bozza[.!]?$/i;
const OTHER = /^(?:✍️\s*)?altro(?: \(scrivilo\))?$/i;
const WHOLE_PLOT = /^tutto(?: l'appezzamento)?/i;
/** Answers that only make sense inside an entry: after it expired, they say so. */
const FLOW_ANSWER = /^(conferma|salva come bozza|salta|oggi|ieri)/i;

const SKIP_BUTTON: Button = { label: '⏭️ Salta', answer: 'salta' };
const CANCEL_BUTTON: Button = { label: '❌ Annulla', answer: 'annulla' };

/** Italian numbers: «2,5», «1.234,5», «12». */
export function parseNumber(text: string): number | null {
  const t = text.trim().replace(/\s/g, '');
  if (!/^-?\d{1,3}(?:\.\d{3})*(?:,\d+)?$|^-?\d+(?:[.,]\d+)?$/.test(t)) return null;
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(normal);
  return Number.isFinite(n) ? n : null;
}

/** The words people write for the units of the field book. */
const UNIT_WORDS: Record<string, string> = {
  kg: 'kg',
  chili: 'kg',
  chilogrammi: 'kg',
  'kg/ha': 'kg_ha',
  'kg/ettaro': 'kg_ha',
  l: 'l',
  lt: 'l',
  litri: 'l',
  'l/ha': 'l_ha',
  'lt/ha': 'l_ha',
  'litri/ha': 'l_ha',
  'l/ettaro': 'l_ha',
  q: 'q',
  quintali: 'q',
  t: 't',
  tonnellate: 't',
  piantine: 'plants',
  'piantine/ha': 'plants_ha',
};

/** «2,5 l/ha» → 2.5 and l_ha; the unit only when it is one of the kind's. */
export function parseAmount(
  text: string,
  units: readonly string[],
): { value: number | null; unit: string | null } {
  const m = /^\s*(-?[\d.,]+)\s*(.*?)\s*$/.exec(text);
  if (!m) return { value: null, unit: null };
  const value = parseNumber(m[1]);
  const word = m[2].toLowerCase().replace(/\s+/g, '').replace('perettaro', '/ha');
  const unit = word ? (UNIT_WORDS[word] ?? null) : null;
  return { value, unit: unit && units.includes(unit) ? unit : null };
}

/** «oggi», «ieri», «12/03», «12/03/2026», «2026-03-12» → YYYY-MM-DD; null when not a day. */
export function parseDay(text: string, today: string): string | null {
  const t = text.trim().toLowerCase();
  const base = new Date(`${today}T12:00:00Z`);
  if (/^oggi$/.test(t)) return today;
  if (/^ieri$/.test(t)) return new Date(base.getTime() - 86_400_000).toISOString().slice(0, 10);
  let y: number, mo: number, d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  const it = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(t);
  if (iso) [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (it) {
    d = Number(it[1]);
    mo = Number(it[2]);
    y = it[3] ? Number(it[3].length === 2 ? `20${it[3]}` : it[3]) : base.getUTCFullYear();
  } else return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

const italianDay = (iso: string) => iso.split('-').reverse().join('/');
const hectares = (m2: number) =>
  (m2 / 10_000).toLocaleString('it-IT', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const number = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 4 });

function normal(text: string): string {
  return text
    .trim()
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('it-IT');
}

/** Asked first, in this order: where, what grows there, when. */
const FIRST = ['plot', 'crop'];

/**
 * The fields the chat asks, in order: plot, crop, the day, then the others as declared; the unit
 * goes with its quantity, the notes are written in the app.
 */
function askedFields(kind: SectorRecordKind): FieldDefinition[] {
  const units = new Set(Object.values(kind.units ?? {}));
  const asked = kind.fields.filter((f) => f.key !== 'notes' && !units.has(f.key));
  const rank = (f: FieldDefinition) => {
    const first = FIRST.indexOf(f.key);
    if (first >= 0) return first;
    return f.key === kind.dateField ? FIRST.length : FIRST.length + 1;
  };
  // A stable sort: the other fields keep their order.
  return asked
    .map((f, i) => ({ f, i }))
    .sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i)
    .map(({ f }) => f);
}

/** A field that only qualifies others (volume measured or estimated), when none of them is set. */
function idleQualifier(kind: SectorRecordKind, key: string, data: Record<string, unknown>) {
  const qualified = Object.entries(kind.qualifiedBy ?? {})
    .filter(([, q]) => q.field === key)
    .map(([value]) => value);
  return qualified.length > 0 && qualified.every((v) => data[v] === undefined);
}

function readState(value: unknown): EntryState | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Partial<EntryState>;
  return s.v === 1 && typeof s.id === 'string' && typeof s.tenantId === 'string'
    ? (s as EntryState)
    : null;
}

export class FieldBookFlow {
  constructor(
    private readonly memory: ConversationMemory,
    private readonly port: FieldBookPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private today(): string {
    return todayInRome(this.now());
  }

  /** Whether the person may write in the field book in chat (for the menu and the help). */
  async available(actor: Principal): Promise<boolean> {
    return (await this.port.options(actor)) !== null;
  }

  /** Starts an entry, of a kind or asking it; an entry already in progress is replaced. */
  async start(ctx: FieldBookContext, kind: string | null, reply: Reply): Promise<void> {
    const options = await this.port.options(ctx.actor);
    if (!options) {
      await reply(
        'ℹ️ Il quaderno di campagna non è disponibile in chat per te: chiedi a un amministratore ' +
          'di attivarlo nella Mini App o di darti il permesso di scriverci.',
      );
      return;
    }
    const state: EntryState = {
      v: 1,
      id: randomUUID(),
      tenantId: ctx.actor.tenantId,
      kind: kind && options.kinds.some((k) => k.kind === kind) ? kind : null,
      data: {},
      shown: {},
      done: [],
      sub: null,
      picks: [],
      expiresAt: 0,
    };
    await reply(`🌾 Nuova voce nel quaderno di ${ctx.tenantName}. Scrivi «annulla» per uscire.`);
    await this.ask(ctx, state, options, reply);
  }

  /** A command arrived while an entry was in progress: it is closed, and the person told. */
  async interrupt(ctx: FieldBookContext, reply: Reply): Promise<void> {
    const state = readState(await this.memory.getPendingEntry(ctx.actor.userId));
    if (!state) return;
    await this.memory.setPendingEntry(ctx.actor.tenantId, ctx.actor.userId, null);
    if (state.tenantId === ctx.actor.tenantId && state.expiresAt > this.now().getTime()) {
      await reply('ℹ️ Ho chiuso la voce del quaderno che stavi scrivendo: non è stata registrata.');
    }
  }

  /** True when the text was an answer to an entry in progress (handled here). */
  async answer(ctx: FieldBookContext, text: string, reply: Reply): Promise<boolean> {
    const state = readState(await this.memory.getPendingEntry(ctx.actor.userId));
    if (!state) return false;
    if (state.tenantId !== ctx.actor.tenantId) {
      // Another organization was chosen meanwhile: that entry is not for this one.
      await this.memory.setPendingEntry(ctx.actor.tenantId, ctx.actor.userId, null);
      return false;
    }
    if (state.expiresAt <= this.now().getTime()) {
      await this.memory.setPendingEntry(ctx.actor.tenantId, ctx.actor.userId, null);
      if (!FLOW_ANSWER.test(text.trim())) return false;
      await reply(
        '⌛ La voce del quaderno che stavi scrivendo è scaduta (30 minuti senza risposte) e non ' +
          'è stata registrata. Ricomincia con «🌾 Quaderno».',
      );
      return true;
    }
    if (CANCEL.test(text.trim())) {
      await this.memory.setPendingEntry(ctx.actor.tenantId, ctx.actor.userId, null);
      await reply('❌ Voce annullata: non ho registrato nulla nel quaderno.');
      return true;
    }
    const options = await this.port.options(ctx.actor);
    if (!options) {
      await this.memory.setPendingEntry(ctx.actor.tenantId, ctx.actor.userId, null);
      await reply('ℹ️ Il quaderno di campagna non è più disponibile in chat per te.');
      return true;
    }
    await this.take(ctx, state, options, text.trim(), reply);
    return true;
  }

  private kindOf(state: EntryState, options: FieldBookOptions): SectorRecordKind | undefined {
    return options.kinds.find((k) => k.kind === state.kind);
  }

  /** The field being asked: the first not answered, skipping what does not apply. */
  private current(state: EntryState, kind: SectorRecordKind): FieldDefinition | 'summary' {
    for (const field of askedFields(kind)) {
      if (state.done.includes(field.key)) continue;
      if (idleQualifier(kind, field.key, state.data)) continue;
      return field;
    }
    return 'summary';
  }

  private async save(ctx: FieldBookContext, state: EntryState): Promise<void> {
    state.expiresAt = this.now().getTime() + ENTRY_TTL_MS;
    await this.memory.setPendingEntry(ctx.actor.tenantId, ctx.actor.userId, state);
  }

  /** Asks the next question (or shows the summary) and remembers where the person is. */
  private async ask(
    ctx: FieldBookContext,
    state: EntryState,
    options: FieldBookOptions,
    reply: Reply,
    problem?: string,
  ): Promise<void> {
    await this.save(ctx, state);
    const before = problem ? `⚠️ ${problem}\n` : '';
    const kind = this.kindOf(state, options);
    if (!kind) {
      await reply(`${before}Che cosa registri?`, {
        buttons: [
          ...options.kinds.map((k) => ({ label: k.label, answer: k.label })),
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    const field = this.current(state, kind);
    if (field === 'summary') {
      await reply(before + this.summary(ctx, state, kind), {
        buttons: [
          { label: '✅ Conferma e invia in revisione', answer: 'conferma' },
          { label: '📝 Salva come bozza', answer: 'salva come bozza' },
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    const label = `${field.label}${field.required ? ' (obbligatorio)' : ''}`;
    const skip = field.required ? [] : [SKIP_BUTTON];
    if (state.sub === 'text') {
      await reply(`${before}Scrivi ${field.label.toLowerCase()}:`, { buttons: [CANCEL_BUTTON] });
      return;
    }
    if (state.sub === 'pick') {
      await reply(`${before}Quale prodotto del catalogo?`, {
        buttons: [
          ...state.picks.map((p) => ({ label: p.label, answer: p.label })),
          { label: `✍️ Lascia scritto a mano`, answer: 'altro' },
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (state.sub === 'unit') {
      const unitKey = kind.units?.[field.key];
      const unitField = kind.fields.find((f) => f.key === unitKey);
      await reply(`${before}In che unità?`, {
        buttons: [
          ...(unitField?.options ?? []).map((o) => ({ label: o.label, answer: o.label })),
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (field.key === 'plot' && kind.plotLink && options.plots.length > 0) {
      await reply(`${before}Su quale appezzamento?`, {
        buttons: [
          ...options.plots.map((p) => ({ label: p.name, answer: p.name })),
          { label: '✍️ Altro (scrivilo)', answer: 'altro' },
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (field.key === 'crop') {
      const plot = options.plots.find((p) => p.id === state.data.plotId);
      const crops = plot?.crops[this.today().slice(0, 4)] ?? [];
      await reply(
        `${before}${label}: ${crops.length ? 'scegli dal piano colturale o scrivila' : 'scrivila'}.`,
        {
          buttons: [...crops.map((c) => ({ label: c, answer: c })), ...skip, CANCEL_BUTTON],
        },
      );
      return;
    }
    if (field.type === 'date') {
      await reply(`${before}${label}: quando? Oppure scrivi il giorno (gg/mm/aaaa).`, {
        buttons: [
          { label: 'Oggi', answer: 'oggi' },
          { label: 'Ieri', answer: 'ieri' },
          ...skip,
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    const registry =
      kind.registryLink && (field.key === 'operator' || field.key === 'equipment')
        ? field.key === 'operator'
          ? options.operators
          : options.equipment
        : null;
    if (registry && registry.length > 0) {
      await reply(`${before}${label}?`, {
        buttons: [
          ...registry.map((r) => ({ label: r.name, answer: r.name })),
          { label: '✍️ Altro (scrivilo)', answer: 'altro' },
          ...skip,
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (field.type === 'choice') {
      await reply(`${before}${label}?`, {
        buttons: [
          ...(field.options ?? []).map((o) => ({ label: o.label, answer: o.label })),
          ...skip,
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (field.key === 'area') {
      const plot = options.plots.find((p) => p.id === state.data.plotId);
      await reply(`${before}${label}: scrivi gli ettari (per esempio 1,5).`, {
        buttons: [
          ...(plot && plot.area > 0
            ? [{ label: `Tutto l'appezzamento (${hectares(plot.area)} ha)`, answer: 'tutto' }]
            : []),
          ...skip,
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (field.type === 'number' && kind.units?.[field.key]) {
      await reply(`${before}${label}: scrivi la quantità con l'unità (per esempio «2,5 l/ha»).`, {
        buttons: [...skip, CANCEL_BUTTON],
      });
      return;
    }
    if (field.key === 'product' && kind.productLink) {
      await reply(`${before}${label}: scrivi il nome o il numero di registrazione.`, {
        buttons: [...skip, CANCEL_BUTTON],
      });
      return;
    }
    await reply(`${before}${label}: scrivilo.`, { buttons: [...skip, CANCEL_BUTTON] });
  }

  /** Takes the answer to the current question. */
  private async take(
    ctx: FieldBookContext,
    state: EntryState,
    options: FieldBookOptions,
    text: string,
    reply: Reply,
  ): Promise<void> {
    const again = (problem: string) => this.ask(ctx, state, options, reply, problem);
    const kind = this.kindOf(state, options);
    if (!kind) {
      const t = normal(text);
      const chosen =
        options.kinds.find((k) => normal(k.label) === t) ??
        options.kinds.find((k) => KIND_WORDS.find((w) => w.word.test(t))?.kind === k.kind);
      if (!chosen) return again('Scegli il tipo di voce con un pulsante.');
      state.kind = chosen.kind;
      return this.ask(ctx, state, options, reply);
    }
    const field = this.current(state, kind);
    if (field === 'summary') return this.finish(ctx, state, kind, text, reply, again);

    const set = (value: unknown, shown: string) => {
      state.data[field.key] = value;
      state.shown[field.key] = shown;
      state.done.push(field.key);
      state.sub = null;
      state.picks = [];
    };
    const next = () => this.ask(ctx, state, options, reply);

    if (SKIP.test(text) && state.sub !== 'unit') {
      if (field.required) return again(`«${field.label}» è obbligatorio.`);
      state.done.push(field.key);
      state.sub = null;
      state.picks = [];
      return next();
    }

    // The unit of a quantity written without it.
    if (state.sub === 'unit') {
      const unitKey = kind.units?.[field.key];
      const unitField = kind.fields.find((f) => f.key === unitKey);
      const option = unitField?.options?.find(
        (o) => normal(o.label) === normal(text) || UNIT_WORDS[normal(text)] === o.value,
      );
      if (!unitKey || !option) return again('Scegli l’unità con un pulsante.');
      state.data[unitKey] = option.value;
      state.shown[field.key] = `${state.shown[field.key]} ${option.label}`;
      state.done.push(field.key);
      state.sub = null;
      return next();
    }

    // A product of the catalog, chosen among those found.
    if (state.sub === 'pick') {
      if (OTHER.test(text)) {
        const written = typeof state.data.product === 'string' ? state.data.product : '';
        set(written, `${written} (scritto a mano: la voce resterà incompleta)`);
        delete state.data.productId;
        return next();
      }
      const pick = state.picks.find((p) => normal(p.label) === normal(text));
      if (!pick) return again('Scegli il prodotto con un pulsante.');
      state.data.productId = pick.id;
      set(pick.name, `${pick.label} (dal catalogo)`);
      return next();
    }

    // Written by hand after «Altro», where it is offered (a plot, an operator, a machine).
    const registryList =
      kind.registryLink && field.key === 'operator'
        ? options.operators
        : kind.registryLink && field.key === 'equipment'
          ? options.equipment
          : [];
    const offersOther =
      (field.key === 'plot' && Boolean(kind.plotLink) && options.plots.length > 0) ||
      registryList.length > 0;
    if (state.sub === 'text' || (offersOther && OTHER.test(text) && state.sub === null)) {
      if (state.sub === null) {
        state.sub = 'text';
        return next();
      }
      const written = text.replace(/\s+/g, ' ').trim();
      if (!written) return again('Scrivi un valore.');
      if (written.length > (field.maxLength ?? MAX_TEXT)) {
        return again(`Al massimo ${field.maxLength ?? MAX_TEXT} caratteri.`);
      }
      if (field.key === 'plot') delete state.data.plotId;
      if (field.key === 'operator') delete state.data.operatorId;
      if (field.key === 'equipment') delete state.data.equipmentId;
      set(written, written);
      return next();
    }

    if (field.key === 'plot' && kind.plotLink && options.plots.length > 0) {
      const plot = options.plots.find((p) => sameText(p.name, text));
      if (!plot) return again('Scegli l’appezzamento con un pulsante, o «Altro» per scriverlo.');
      state.data.plotId = plot.id;
      set(plot.name, plot.name);
      return next();
    }

    if (field.type === 'date') {
      const day = parseDay(text, this.today());
      if (!day) return again('Non ho capito il giorno: scrivilo come gg/mm/aaaa.');
      if (kind.pastOnly && day > this.today()) return again('La data non può essere dopo oggi.');
      set(day, italianDay(day));
      return next();
    }

    const registryKey =
      kind.registryLink && (field.key === 'operator' || field.key === 'equipment')
        ? field.key
        : null;
    if (registryKey) {
      const list = registryKey === 'operator' ? options.operators : options.equipment;
      const found = list.find((r) => sameText(r.name, text));
      if (found) {
        state.data[`${registryKey}Id`] = found.id;
        set(found.name, found.name);
        return next();
      }
      if (list.length > 0) return again('Scegli con un pulsante, o «Altro» per scriverlo.');
    }

    if (field.type === 'choice') {
      const t = normal(text);
      const option = field.options?.find((o) => normal(o.label) === t || o.value === t);
      if (!option) return again('Scegli con un pulsante.');
      set(option.value, option.label);
      return next();
    }

    if (field.type === 'number') {
      const unitKey = kind.units?.[field.key];
      const plot = options.plots.find((p) => p.id === state.data.plotId);
      let value: number | null;
      let unit: string | null = null;
      if (field.key === 'area' && WHOLE_PLOT.test(text) && plot && plot.area > 0) {
        value = Math.round(plot.area) / 10_000;
      } else if (unitKey) {
        const unitField = kind.fields.find((f) => f.key === unitKey);
        ({ value, unit } = parseAmount(
          text,
          (unitField?.options ?? []).map((o) => o.value),
        ));
      } else {
        value = parseNumber(text);
      }
      if (value === null) return again('Non ho capito il numero: scrivilo come 2,5.');
      const problem = numberProblem(field, value);
      if (problem) return again(problem);
      if (unitKey && !unit) {
        // A quantity without a clear unit: the unit is asked, never guessed.
        state.data[field.key] = value;
        state.shown[field.key] = number(value);
        state.sub = 'unit';
        return next();
      }
      if (unitKey && unit) {
        const unitLabel = kind.fields
          .find((f) => f.key === unitKey)
          ?.options?.find((o) => o.value === unit)?.label;
        state.data[unitKey] = unit;
        set(value, `${number(value)} ${unitLabel ?? unit}`);
        return next();
      }
      set(value, field.key === 'area' ? `${number(value)} ha` : number(value));
      return next();
    }

    // Text: a product is searched in the catalog first.
    const written = text.replace(/\s+/g, ' ').trim();
    if (written.length > (field.maxLength ?? MAX_TEXT)) {
      return again(`Al massimo ${field.maxLength ?? MAX_TEXT} caratteri.`);
    }
    if (field.key === 'product' && kind.productLink) {
      const found =
        written.length >= 2 ? await this.port.products(ctx.actor, kind.kind, written) : [];
      state.data.product = written;
      if (found.length === 0) {
        set(written, `${written} (scritto a mano: la voce resterà incompleta)`);
        await reply(
          `ℹ️ «${written}» non è nel catalogo: lo scrivo a mano. Si sceglie dal catalogo anche ` +
            'dopo, nella Mini App.',
        );
        return next();
      }
      state.sub = 'pick';
      state.picks = found.slice(0, MAX_PRODUCTS).map((p) => ({
        id: p.id,
        name: p.name,
        label: p.registrationNumber ? `${p.name} (reg. ${p.registrationNumber})` : p.name,
      }));
      return next();
    }
    set(written, written);
    return next();
  }

  /** The summary answered: saved in review, as a draft, or asked again. */
  private async finish(
    ctx: FieldBookContext,
    state: EntryState,
    kind: SectorRecordKind,
    text: string,
    reply: Reply,
    again: (problem: string) => Promise<void>,
  ): Promise<void> {
    const draft = DRAFT.test(text);
    if (!draft && !CONFIRM.test(text)) {
      return again('Conferma, salva come bozza o annulla con un pulsante.');
    }
    // A double tap or a message sent twice: only the first one saves.
    if (!(await this.memory.claimPendingEntry(ctx.actor.userId, state.id))) {
      await reply('ℹ️ Questa voce è già stata registrata.');
      return;
    }
    const data = { ...state.data };
    for (const key of Object.keys(data)) {
      if (data[key] === undefined) delete data[key];
    }
    try {
      const saved = await this.port.save(ctx.actor, { kind: kind.kind, data, draft, via: ctx.via });
      const outcome =
        saved.state === 'INCOMPLETE'
          ? `⚠️ Incompleta: ${saved.reasons.join(' · ')}. Completala nella Mini App o nella dashboard.`
          : saved.state === 'DRAFT'
            ? '📝 Salvata come bozza: inviala in revisione quando è pronta.'
            : '⏳ In revisione: la approva chi ha il permesso.';
      await reply(
        `✅ Registrata nel quaderno: «${saved.title}».\n${outcome}`,
        ctx.miniAppUrl
          ? { webApp: { label: '📱 Aggiungi una foto nell’app', url: ctx.miniAppUrl } }
          : undefined,
      );
    } catch (err: unknown) {
      const message = err instanceof Error && 'statusCode' in err ? err.message : null;
      await reply(
        message
          ? `⚠️ Non registrata: ${message}.`
          : '⚠️ Non sono riuscito a registrare la voce. Riprova più tardi.',
      );
      if (!message) throw err;
    }
  }

  private summary(ctx: FieldBookContext, state: EntryState, kind: SectorRecordKind): string {
    const lines = askedFields(kind)
      .filter((f) => state.shown[f.key] !== undefined)
      .map((f) => `• ${f.label}: ${state.shown[f.key]}`);
    return [
      `📒 Riepilogo — ${kind.label} per ${ctx.tenantName}`,
      ...lines,
      '',
      'Note e foto si aggiungono nella Mini App.',
    ].join('\n');
  }
}

/** What is wrong with a number for its field, in Italian; null when it is fine. */
function numberProblem(field: FieldDefinition, value: number): string | null {
  if (field.min !== undefined && value < field.min) return `Il minimo è ${number(field.min)}.`;
  if (field.max !== undefined && value > field.max) return `Il massimo è ${number(field.max)}.`;
  const decimals = field.decimals;
  if (decimals === undefined) return null;
  const scaled = value * 10 ** decimals;
  if (Math.abs(Math.round(scaled) - scaled) > 1e-6) {
    return decimals === 0 ? 'Scrivi un numero intero.' : `Al massimo ${decimals} decimali.`;
  }
  return null;
}
