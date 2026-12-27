import { randomUUID } from 'node:crypto';

import { todayInRome } from '../../core/compliance/compliance.dates.js';

import {
  askedFields,
  hectares,
  idleQualifier,
  italianDay,
  looksLikeSentence,
  named,
  normal,
  number,
  numberProblem,
  parseAmount,
  parseArea,
  parseDay,
  parseSpokenNumber,
  parseUnit,
  PER_HECTOLITRE,
  shareWord,
  similarNames,
  UNIT_WORDS,
} from './field-book.parse.js';
import { completeFromSentence, MIN_CONFIDENCE, settleProposal } from './field-book.proposal.js';

import type { ConversationMemory } from './conversation.memory.js';
import type { Proposal, ProposalSource } from '../../ai/field-book/field-book-extractor.js';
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
 *
 * Fase 4E-2: with the AI on for the company, «✍️ Descrivi in una frase» lets the AI propose the
 * fields from a sentence, and a photo sent during an entry is read as the label of the product.
 * Only a proposal: the values are matched by fixed rules (field-book.proposal.ts), the rest is
 * asked, the summary says where each value comes from, «✏️ Correggi» changes any of them, and the
 * person always confirms. Without the AI, or when it fails, the chat goes on step by step.
 *
 * SPE F5a: numbers, quantities and days also as people say them. A plot named almost like one of
 * the company's is asked, with the closest first; when the sentence and the label name different
 * products, the chat says so and the person chooses.
 *
 * A whole sentence is never taken as the answer to one question: before any answer it is read as
 * with «✍️ Descrivi in una frase», later the chat asks whether to use it for the missing fields.
 */

export { parseAmount, parseDay, parseNumber } from './field-book.parse.js';

export const ENTRY_TTL_MS = 30 * 60_000;
const MAX_PRODUCTS = 5;
const MAX_TEXT = 300;
const MAX_NAME = 80;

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
  /** Fase 4E-2: whether the AI may propose the fields (on for the server and the company). */
  ai?: boolean;
};

/** What the AI proposed, kept with the entry until it is saved or cancelled. */
export type StoredProposal = {
  source: ProposalSource;
  provider: string;
  model: string;
  inputHash: string;
  ocrConfidence: number | null;
  values: Array<{ field: string; value: string; confidence: number }>;
};

/** The field book as the chat sees it: a port, so the flow is tested without the database. */
export type FieldBookPort = {
  /** What the person may write, or null when they cannot write in the field book in chat. */
  options(actor: Principal, via: ChatChannel): Promise<FieldBookOptions | null>;
  /** Products of the catalog for an entry of this kind, best first. */
  products(
    actor: Principal,
    kind: string,
    query: string,
    via: ChatChannel,
  ): Promise<
    Array<FieldBookChoice & { registrationNumber: string | null; problem?: string | null }>
  >;
  /** Saves the entry; what the review says of it. */
  save(
    actor: Principal,
    input: { kind: string; data: Record<string, unknown>; draft: boolean; via: ChatChannel },
  ): Promise<{ id: string; title: string; state: string | null; reasons: string[] }>;
  /** Fase 4E-2: the fields of a sentence proposed by the AI; null when it cannot propose. */
  propose?(
    actor: Principal,
    kind: string,
    text: string,
    via: ChatChannel,
  ): Promise<Proposal | null>;
  /** Fase 4E-2: name and registration number from the photo of a label; null when unreadable. */
  readLabel?(actor: Principal, content: Buffer, via: ChatChannel): Promise<Proposal | null>;
  /** Fase 4E-2: records what the AI proposed and what the person kept, never changed after. */
  recordProposals?(
    actor: Principal,
    input: {
      recordId: string | null;
      kind: string;
      via: ChatChannel;
      outcome: 'saved' | 'draft' | 'cancelled';
      proposals: Array<
        Omit<StoredProposal, 'values'> & {
          values: Array<{ field: string; value: string; confidence: number; kept: boolean }>;
        }
      >;
    },
  ): Promise<void>;
  /** Fase 4E-2: attaches the photo of the label to the entry saved. */
  attach?(
    actor: Principal,
    input: { recordId: string; fileName: string; content: Buffer; via: ChatChannel },
  ): Promise<void>;
};

/** A photo received during an entry: downloaded only when it is read. */
export type FieldBookPhoto = {
  fileName: string;
  fileSize?: number;
  ref?: string;
  download: () => Promise<Buffer>;
};

export type FieldBookContext = {
  actor: Principal;
  tenantName: string;
  via: ChatChannel;
  miniAppUrl?: string;
  /** SPE F5a: when the person sent the message, for «oggi» and «ieri»; now when absent. */
  sentAt?: Date;
  /** Downloads again a photo from its id on the channel, to attach it once the entry is saved. */
  download?: (ref: string) => Promise<Buffer>;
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
  sub: 'text' | 'pick' | 'unit' | 'sentence' | 'fix' | 'said' | null;
  /** The products offered for the current step: the name, and the button with its number. */
  picks: Array<{ id: string; name: string; label: string }>;
  expiresAt: number;
  /** Fase 4E-2: the fields proposed by the AI (and not corrected), with where they come from. */
  proposed?: Record<string, { source: ProposalSource; confidence: number }>;
  proposals?: StoredProposal[];
  /** The photo of the label, attached to the entry once saved. */
  photo?: { ref: string; fileName: string };
  /** A whole sentence that came as an answer, until the person says what to do with it. */
  said?: { text: string; sub: 'text' | null };
  /** SPE F5a: the plot named in a sentence, when it is not one of the company's as written. */
  plotSaid?: string;
  /** SPE F5a: the product named by each source; null id when it is not found in the catalog. */
  products?: Partial<Record<ProposalSource, ProductSaid>>;
  /** SPE F5a: the two sources name different products: the person chooses. */
  productClash?: boolean;
  /** The source of the product chosen between the two. */
  productFrom?: ProposalSource;
};

type ProductSaid = { id: string | null; name: string; label: string };

/** Different products: two of the catalog, or a name without a word of the other. */
function differ(a: ProductSaid, b: ProductSaid): boolean {
  if (!a.id && !b.id) return false;
  return a.id && b.id ? a.id !== b.id : !shareWord(a.name, b.name);
}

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
const SENTENCE = /^(?:✍️\s*)?descrivi(?: in una frase)?[.!]?$/i;
const STEP_BY_STEP = /^(?:👣\s*)?passo per passo[.!]?$/i;
const FIX = /^(?:✏️\s*)?correggi(?: un campo)?[.!]?$/i;
/** Answers that only make sense inside an entry: after it expired, they say so. */
const FLOW_ANSWER = /^(conferma|salva come bozza|salta|oggi|ieri)/i;

const SKIP_BUTTON: Button = { label: '⏭️ Salta', answer: 'salta' };
const CANCEL_BUTTON: Button = { label: '❌ Annulla', answer: 'annulla' };
const SENTENCE_BUTTON: Button = { label: '✍️ Descrivi in una frase', answer: 'descrivi' };
const FIX_BUTTON: Button = { label: '✏️ Correggi un campo', answer: 'correggi' };
const USE_SAID = /^(?:✅\s*)?usa la frase[.!]?$/i;
const KEEP_SAID = /^(?:✍️\s*)?tienila come risposta[.!]?$/i;
const NEW_SAID = /^(?:🌾\s*)?nuova voce con questa frase[.!]?$/i;
const NEW_SAID_BUTTON: Button = {
  label: '🌾 Nuova voce con questa frase',
  answer: 'nuova voce con questa frase',
};
/** The product named in the sentence, taken as it is said: the label or the answer of its button. */
const USE_NAME = /^(?:✍️\s*)?usa «(.+)»$/iu;
/** A text field this long is a description («Cosa si è osservato»): a sentence is its answer. */
const DESCRIPTION_LENGTH = 300;
/** As much of a sentence as the AI reads. */
const MAX_SAID = 1_000;
const USE_SAID_BUTTON: Button = { label: '✅ Usa la frase', answer: 'usa la frase' };
const KEEP_SAID_BUTTON: Button = {
  label: '✍️ Tienila come risposta',
  answer: 'tienila come risposta',
};
const NOT_READ = 'Non sono riuscito a leggerla, procediamo passo per passo.';
const PROPOSAL_LABELS: Record<ProposalSource, string> = {
  text: 'dalla frase',
  label: 'dall’etichetta',
};

function readState(value: unknown): EntryState | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Partial<EntryState>;
  return s.v === 1 && typeof s.id === 'string' && typeof s.tenantId === 'string'
    ? (s as EntryState)
    : null;
}

/** Where the rest of an entry is done: the app the person is talking from, else the Mini App. */
const inApp = (ctx: Pick<FieldBookContext, 'via'>) =>
  ctx.via === 'mobile' ? 'nel modulo «Quaderno di campagna»' : 'nella Mini App';

export class FieldBookFlow {
  constructor(
    private readonly memory: ConversationMemory,
    private readonly port: FieldBookPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The day of the message in Rome: one read late, after a restart, keeps its own «oggi». */
  private today(ctx: FieldBookContext): string {
    const now = this.now();
    return todayInRome(ctx.sentAt && ctx.sentAt < now ? ctx.sentAt : now);
  }

  /** Whether the person may write in the field book in chat (for the menu and the help). */
  async available(actor: Principal, via: ChatChannel): Promise<boolean> {
    return (await this.port.options(actor, via)) !== null;
  }

  private blank(ctx: FieldBookContext, kind: string | null): EntryState {
    return {
      v: 1,
      id: randomUUID(),
      tenantId: ctx.actor.tenantId,
      kind,
      data: {},
      shown: {},
      done: [],
      sub: null,
      picks: [],
      expiresAt: 0,
    };
  }

  /** Starts an entry, of a kind or asking it; an entry already in progress is replaced. */
  async start(ctx: FieldBookContext, kind: string | null, reply: Reply): Promise<void> {
    const options = await this.port.options(ctx.actor, ctx.via);
    if (!options) {
      await reply(
        'ℹ️ Il quaderno di campagna non è disponibile in chat per te: chiedi a un amministratore ' +
          `di attivarlo${ctx.via === 'mobile' ? '' : ' nella Mini App'} o di darti il permesso di scriverci.`,
      );
      return;
    }
    const state = this.blank(ctx, kind && options.kinds.some((k) => k.kind === kind) ? kind : null);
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
      await this.recordProposals(ctx, state, null, 'cancelled');
      return true;
    }
    const options = await this.port.options(ctx.actor, ctx.via);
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

  private fieldKey(state: EntryState, kind: SectorRecordKind): string {
    const field = this.current(state, kind);
    return field === 'summary' ? field : field.key;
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
    const asked = this.kindOf(state, options);
    if (
      state.productClash &&
      state.sub === null &&
      asked &&
      this.fieldKey(state, asked) === 'product'
    ) {
      state.sub = 'pick';
      state.picks = Object.values(state.products ?? {}).flatMap((p) =>
        p.id ? [{ id: p.id, name: p.name, label: p.label }] : [],
      );
    }
    await this.save(ctx, state);
    const before = problem ? `⚠️ ${problem}\n` : '';
    const kind = this.kindOf(state, options);
    if (!kind) {
      const kept = state.said ? 'Ho tenuto la frase: la leggo appena scegli. ' : '';
      await reply(`${before}${kept}Che cosa registri?`, {
        buttons: [
          ...options.kinds.map((k) => ({ label: k.label, answer: k.label })),
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (state.sub === 'fix') {
      await reply(`${before}Quale campo correggi?`, {
        buttons: [
          ...askedFields(kind)
            .filter((f) => state.shown[f.key] !== undefined)
            .map((f) => ({ label: f.label, answer: f.label })),
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    const field = this.current(state, kind);
    if (state.sub === 'said' && field !== 'summary') {
      await reply(
        `${before}Questa sembra una frase intera, non la risposta a «${field.label}». ` +
          (this.canPropose(options)
            ? 'Posso usarla per i campi che mancano, senza cambiare quelli già compilati, o per una ' +
              'voce nuova (quella aperta non viene registrata). Oppure '
            : 'Per continuare ') +
          'scrivi solo la risposta.',
        {
          buttons: [
            ...(this.canPropose(options) ? [USE_SAID_BUTTON, NEW_SAID_BUTTON] : []),
            ...(this.freeText(state, options, kind, field) ? [KEEP_SAID_BUTTON] : []),
            CANCEL_BUTTON,
          ],
        },
      );
      return;
    }
    if (field === 'summary') {
      await reply(before + this.summary(ctx, state, kind), {
        buttons: [
          { label: '✅ Conferma e invia in revisione', answer: 'conferma' },
          { label: '📝 Salva come bozza', answer: 'salva come bozza' },
          ...(Object.keys(state.shown).length > 0 ? [FIX_BUTTON] : []),
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (state.sub === 'sentence') {
      await reply(
        `${before}✍️ Scrivi in una frase che cosa hai fatto, per esempio: «ieri trattato Vigna ` +
          'alta con Rame 20, 2,5 l/ha, operatore Anna». Ti propongo i campi; li controlli prima ' +
          'di confermare.',
        { buttons: [{ label: '👣 Passo per passo', answer: 'passo per passo' }, CANCEL_BUTTON] },
      );
      return;
    }
    // Fase 4E-2: at the first question, the AI may propose the fields from a sentence.
    const sentence = this.offersSentence(state, options) ? [SENTENCE_BUTTON] : [];
    const label = `${field.label}${field.required ? ' (obbligatorio)' : ''}`;
    const skip = field.required ? [] : [SKIP_BUTTON];
    if (state.sub === 'text') {
      await reply(`${before}Scrivi ${field.label.toLowerCase()}:`, { buttons: [CANCEL_BUTTON] });
      return;
    }
    if (state.sub === 'pick') {
      await reply(
        before +
          (state.productClash
            ? 'La frase e l’etichetta indicano prodotti diversi: quale hai usato?'
            : 'Quale prodotto del catalogo?'),
        {
          buttons: [
            ...state.picks.map((p) => ({ label: p.label, answer: p.label })),
            state.productClash
              ? { label: '✍️ Altro (scrivilo)', answer: 'altro' }
              : { label: `✍️ Lascia scritto a mano`, answer: 'altro' },
            CANCEL_BUTTON,
          ],
        },
      );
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
      const near = state.plotSaid ? similarNames(options.plots, state.plotSaid) : [];
      const question =
        near.length > 0
          ? `Ho letto «${state.plotSaid}», ma non è il nome di un tuo appezzamento. Quale intendi?`
          : 'Su quale appezzamento?';
      await reply(before + question, {
        buttons: [
          ...[...near, ...options.plots.filter((p) => !near.includes(p))].map((p) => ({
            label: p.name,
            answer: p.name,
          })),
          { label: '✍️ Altro (scrivilo)', answer: 'altro' },
          ...sentence,
          CANCEL_BUTTON,
        ],
      });
      return;
    }
    if (field.key === 'crop') {
      const plot = options.plots.find((p) => p.id === state.data.plotId);
      const crops = plot?.crops[this.today(ctx).slice(0, 4)] ?? [];
      await reply(
        `${before}${label}: ${crops.length ? 'scegli dal piano colturale o scrivila' : 'scrivila'}.`,
        {
          buttons: [
            ...crops.map((c) => ({ label: c, answer: c })),
            ...skip,
            ...sentence,
            CANCEL_BUTTON,
          ],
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
          ...sentence,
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
      const name = state.products?.text?.id === null ? state.products.text.name : null;
      await reply(
        name
          ? `${before}${label}: ho capito «${name}», ma non lo trovo con certezza nel catalogo. ` +
              'Lo uso, o scrivi il nome o il numero di registrazione?'
          : `${before}${label}: scrivi il nome o il numero di registrazione.`,
        {
          buttons: [
            ...(name ? [{ label: `✍️ Usa «${name}»`, answer: `usa «${name}»` }] : []),
            ...skip,
            CANCEL_BUTTON,
          ],
        },
      );
      return;
    }
    await reply(`${before}${label}: scrivilo.`, { buttons: [...skip, ...sentence, CANCEL_BUTTON] });
  }

  private canPropose(options: FieldBookOptions): boolean {
    return options.ai === true && this.port.propose !== undefined;
  }

  /** Whether the current question takes any text as it is written. */
  private freeText(
    state: EntryState,
    options: FieldBookOptions,
    kind: SectorRecordKind,
    field: FieldDefinition,
  ): boolean {
    if ((state.said?.sub ?? state.sub) === 'text') return true;
    if (field.type !== 'text') return false;
    if (field.key === 'plot') return !(kind.plotLink && options.plots.length > 0);
    if (kind.registryLink && field.key === 'operator') return options.operators.length === 0;
    if (kind.registryLink && field.key === 'equipment') return options.equipment.length === 0;
    return true;
  }

  /** A whole sentence where one answer was asked; not when it does answer the question. */
  private isWholeSentence(
    ctx: FieldBookContext,
    state: EntryState,
    options: FieldBookOptions,
    kind: SectorRecordKind,
    field: FieldDefinition,
    text: string,
  ): boolean {
    if (!looksLikeSentence(text)) return false;
    if (field.type === 'text' && (field.maxLength ?? 0) >= DESCRIPTION_LENGTH) return false;
    if (field.type === 'date' && parseDay(text, this.today(ctx))) return false;
    if (field.type === 'number') {
      const unitKey = kind.units?.[field.key];
      const units = kind.fields.find((f) => f.key === unitKey)?.options ?? [];
      const value = unitKey
        ? parseAmount(
            text,
            units.map((o) => o.value),
          ).value
        : field.key === 'area'
          ? parseArea(text)
          : parseSpokenNumber(text);
      if (value !== null || (unitKey && PER_HECTOLITRE.test(text))) return false;
    }
    // Without the AI, a question with its own check already refuses the sentence.
    return this.canPropose(options) || this.freeText(state, options, kind, field);
  }

  /** Before any answer, when the AI may propose: the sentence is offered. */
  private offersSentence(state: EntryState, options: FieldBookOptions): boolean {
    return (
      this.canPropose(options) &&
      state.sub === null &&
      state.done.length === 0 &&
      !(state.proposals ?? []).some((p) => p.source === 'text')
    );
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
      const told = this.canPropose(options) && looksLikeSentence(text);
      if (told) state.said = { text, sub: null };
      const t = normal(text);
      const chosen =
        options.kinds.find((k) => normal(k.label) === t) ??
        options.kinds.find((k) => KIND_WORDS.find((w) => w.word.test(t))?.kind === k.kind);
      if (!chosen) {
        return told
          ? this.ask(ctx, state, options, reply)
          : again('Scegli il tipo di voce con un pulsante.');
      }
      state.kind = chosen.kind;
      const sentence = state.said?.text;
      delete state.said;
      return sentence
        ? this.fromSentence(ctx, state, options, chosen, sentence, reply)
        : this.ask(ctx, state, options, reply);
    }
    // A whole sentence came as an answer: used for the missing fields, kept, or answered again.
    let keep = false;
    if (state.sub === 'said') {
      const said = state.said;
      if (said && USE_SAID.test(text) && this.canPropose(options)) {
        delete state.said;
        state.sub = null;
        return this.fromSentence(ctx, state, options, kind, said.text, reply);
      }
      if (said && NEW_SAID.test(text) && this.canPropose(options)) {
        await this.recordProposals(ctx, state, null, 'cancelled');
        await reply(
          `🌾 Nuova voce nel quaderno di ${ctx.tenantName}: ${kind.label}. Quella di prima non è ` +
            'stata registrata.',
        );
        const fresh = this.blank(ctx, kind.kind);
        return this.fromSentence(ctx, fresh, options, kind, said.text, reply);
      }
      const asked = this.current(state, kind);
      keep =
        said !== undefined &&
        asked !== 'summary' &&
        KEEP_SAID.test(text) &&
        this.freeText(state, options, kind, asked);
      if (keep) text = said!.text;
      state.sub = said?.sub ?? null;
      delete state.said;
    }
    // Fase 4E-2: a field to correct, chosen from the summary or during the questions.
    if (state.sub === 'fix') {
      const chosen = askedFields(kind).find(
        (f) => state.shown[f.key] !== undefined && normal(f.label) === normal(text),
      );
      if (!chosen) return again('Scegli il campo con un pulsante.');
      this.clear(state, kind, chosen.key);
      if (chosen.key === 'product') delete state.products;
      state.sub = null;
      return this.ask(ctx, state, options, reply);
    }
    if (FIX.test(text) && state.sub === null && Object.keys(state.shown).length > 0) {
      state.sub = 'fix';
      return this.ask(ctx, state, options, reply);
    }
    if (state.sub === 'sentence') {
      if (STEP_BY_STEP.test(text)) {
        state.sub = null;
        return this.ask(ctx, state, options, reply);
      }
      state.sub = null;
      return this.fromSentence(ctx, state, options, kind, text, reply);
    }
    if (SENTENCE.test(text) && this.offersSentence(state, options)) {
      state.sub = 'sentence';
      return this.ask(ctx, state, options, reply);
    }

    const field = this.current(state, kind);
    if (field === 'summary') return this.finish(ctx, state, kind, text, reply, again);

    // The button of a sentence already used or left: never the answer to another question.
    if (!keep && [USE_SAID, KEEP_SAID, NEW_SAID].some((b) => b.test(text))) {
      return this.ask(ctx, state, options, reply);
    }
    if (
      !keep &&
      (state.sub === null || state.sub === 'text') &&
      this.isWholeSentence(ctx, state, options, kind, field, text)
    ) {
      if (state.sub === null && state.done.length === 0 && this.canPropose(options)) {
        return this.fromSentence(ctx, state, options, kind, text, reply);
      }
      state.said = { text: text.slice(0, MAX_SAID), sub: state.sub };
      state.sub = 'said';
      return this.ask(ctx, state, options, reply);
    }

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
      const option =
        unitField?.options?.find(
          (o) => normal(o.label) === normal(text) || UNIT_WORDS[normal(text)] === o.value,
        ) ??
        unitField?.options?.find(
          (o) =>
            o.value ===
            parseUnit(
              text,
              (unitField.options ?? []).map((u) => u.value),
            ),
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
      if (OTHER.test(text) && state.productClash) {
        // Neither of the two: written by the person, without the photo of another product.
        delete state.productClash;
        state.sub = null;
        state.picks = [];
        await this.dropPhoto(state, reply);
        return next();
      }
      if (OTHER.test(text)) {
        const written = typeof state.data.product === 'string' ? state.data.product : '';
        set(written, `${written} (scritto a mano: la voce resterà incompleta)`);
        delete state.data.productId;
        return next();
      }
      const pick = state.picks.find((p) => normal(p.label) === normal(text));
      if (!pick) return again('Scegli il prodotto con un pulsante.');
      state.data.productId = pick.id;
      if (state.productClash) {
        delete state.productClash;
        state.productFrom = state.products?.label?.id === pick.id ? 'label' : 'text';
        if (state.productFrom === 'text') await this.dropPhoto(state, reply);
      }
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
      const plot = named(options.plots, text);
      if (!plot && similarNames(options.plots, text).length > 0) {
        state.plotSaid = text.slice(0, MAX_NAME);
        return next();
      }
      if (!plot) return again('Scegli l’appezzamento con un pulsante, o «Altro» per scriverlo.');
      state.data.plotId = plot.id;
      delete state.plotSaid;
      set(plot.name, plot.name);
      return next();
    }

    if (field.type === 'date') {
      const day = parseDay(text, this.today(ctx));
      if (!day) return again('Non ho capito il giorno: scrivilo come gg/mm/aaaa.');
      if (kind.pastOnly && day > this.today(ctx)) return again('La data non può essere dopo oggi.');
      set(day, italianDay(day));
      return next();
    }

    const registryKey =
      kind.registryLink && (field.key === 'operator' || field.key === 'equipment')
        ? field.key
        : null;
    if (registryKey) {
      const list = registryKey === 'operator' ? options.operators : options.equipment;
      const found = named(list, text);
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
        value = field.key === 'area' ? parseArea(text) : parseSpokenNumber(text);
      }
      if (value === null && unitKey && PER_HECTOLITRE.test(text)) {
        return again('Qui va la quantità per ettaro o quella totale, non la dose per ettolitro.');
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
    const usedName =
      field.key === 'product' && kind.productLink ? USE_NAME.exec(text.trim()) : null;
    const written = (usedName?.[1] ?? text).replace(/\s+/g, ' ').trim();
    if (written.length > (field.maxLength ?? MAX_TEXT)) {
      return again(`Al massimo ${field.maxLength ?? MAX_TEXT} caratteri.`);
    }
    if (field.key === 'product' && kind.productLink) {
      const found =
        written.length >= 2 ? await this.port.products(ctx.actor, kind.kind, written, ctx.via) : [];
      state.data.product = written;
      if (found.length === 0) {
        set(written, `${written} (scritto a mano: la voce resterà incompleta)`);
        await reply(
          `ℹ️ «${written}» non è nel catalogo: lo scrivo a mano. Si sceglie dal catalogo anche ` +
            `dopo, ${inApp(ctx)}.`,
        );
        return next();
      }
      state.sub = 'pick';
      state.picks = found.slice(0, MAX_PRODUCTS).map((p) => ({
        id: p.id,
        name: p.name,
        label:
          (p.registrationNumber ? `${p.name} (reg. ${p.registrationNumber})` : p.name) +
          // SPE F6b: said to the person, who may choose it all the same.
          (p.problem ? ` ⚠️ ${p.problem}` : ''),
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
    let saved: Awaited<ReturnType<FieldBookPort['save']>>;
    try {
      saved = await this.port.save(ctx.actor, { kind: kind.kind, data, draft, via: ctx.via });
      const outcome =
        saved.state === 'INCOMPLETE'
          ? `⚠️ Incompleta: ${saved.reasons.join(' · ')}. Completala ${inApp(ctx)} o nella dashboard.`
          : saved.state === 'DRAFT'
            ? '📝 Salvata come bozza: inviala in revisione quando è pronta.'
            : '⏳ In revisione: la approva chi ha il permesso.';
      const attached = await this.attachPhoto(ctx, state, saved.id);
      await reply(
        `✅ Registrata nel quaderno: «${saved.title}».\n${outcome}` +
          (attached === true ? '\n📎 Ho allegato la foto dell’etichetta.' : '') +
          (attached === false
            ? `\n⚠️ Non sono riuscito ad allegare la foto dell’etichetta: aggiungila ${inApp(ctx)}.`
            : ''),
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
      return;
    }
    // What the AI proposed is kept with the entry; a failure here is logged, the entry stays.
    await this.recordProposals(ctx, state, saved.id, draft ? 'draft' : 'saved');
  }

  /** The photo of the label on the entry saved: true, false when it failed, null when none. */
  private async attachPhoto(
    ctx: FieldBookContext,
    state: EntryState,
    recordId: string,
  ): Promise<boolean | null> {
    if (!state.photo || !ctx.download || !this.port.attach) return null;
    try {
      const content = await ctx.download(state.photo.ref);
      await this.port.attach(ctx.actor, {
        recordId,
        fileName: state.photo.fileName,
        content,
        via: ctx.via,
      });
      return true;
    } catch {
      return false;
    }
  }

  private async recordProposals(
    ctx: FieldBookContext,
    state: EntryState,
    recordId: string | null,
    outcome: 'saved' | 'draft' | 'cancelled',
  ): Promise<void> {
    const proposals = state.proposals ?? [];
    if (proposals.length === 0 || !this.port.recordProposals || !state.kind) return;
    const proposed = state.proposed ?? {};
    await this.port.recordProposals(ctx.actor, {
      recordId,
      kind: state.kind,
      via: ctx.via,
      outcome,
      proposals: proposals.map((p) => ({
        ...p,
        values: p.values.map((v) => ({
          ...v,
          kept:
            outcome !== 'cancelled' &&
            (proposed[v.field]?.source === p.source ||
              (v.field === 'product' && state.productFrom === p.source)),
        })),
      })),
    });
  }

  /** The photo is of a product that was not used: it is not attached to the entry. */
  private async dropPhoto(state: EntryState, reply: Reply): Promise<void> {
    if (!state.photo) return;
    delete state.photo;
    await reply('ℹ️ Non allego la foto: è l’etichetta di un altro prodotto.');
  }

  /**
   * SPE F5a: what each source says of the product; when they differ, no one is kept and the person
   * is asked. True when they differ.
   */
  private compareProducts(state: EntryState, kind: SectorRecordKind, proposal: Proposal): boolean {
    const said = proposal.values.find(
      (v) => v.field === 'product' && v.confidence >= MIN_CONFIDENCE,
    );
    const found = state.proposed?.product?.source === proposal.source;
    if (!said && !found) return false;
    const products = (state.products ??= {});
    // A second sentence without a product of the catalog keeps the name said in the first one.
    if (proposal.source === 'text' && !found && products.text) return false;
    products[proposal.source] = found
      ? {
          id: state.data.productId as string,
          name: state.data.product as string,
          label: state.shown.product.replace(/ \(dal catalogo\)$/, ''),
        }
      : { id: null, name: said!.text.slice(0, MAX_NAME), label: said!.text.slice(0, MAX_NAME) };
    const { text, label } = products;
    if (!text || !label || !differ(text, label)) return false;
    this.clear(state, kind, 'product');
    state.productClash = true;
    return true;
  }

  /** Removes a field (and its id or unit) to ask it again. */
  private clear(state: EntryState, kind: SectorRecordKind, key: string): void {
    const linked: Record<string, string[]> = {
      plot: ['plotId'],
      product: ['productId'],
      operator: ['operatorId'],
      equipment: ['equipmentId'],
    };
    for (const k of [key, ...(linked[key] ?? []), kind.units?.[key] ?? '']) {
      if (k) delete state.data[k];
    }
    delete state.shown[key];
    if (key === 'product') {
      delete state.productClash;
      delete state.productFrom;
    }
    if (state.proposed) delete state.proposed[key];
    state.done = state.done.filter((k) => k !== key);
    state.picks = [];
  }

  /** Fase 4E-2: the fields of a sentence, proposed by the AI and matched by fixed rules. */
  private async fromSentence(
    ctx: FieldBookContext,
    state: EntryState,
    options: FieldBookOptions,
    kind: SectorRecordKind,
    text: string,
    reply: Reply,
  ): Promise<void> {
    const read = this.port.propose
      ? await this.port.propose(ctx.actor, kind.kind, text, ctx.via).catch(() => null)
      : null;
    if (!read) return this.ask(ctx, state, options, reply, NOT_READ);
    const proposal = { ...read, values: completeFromSentence(kind, read.values, text) };
    const more = state.done.length > 0;
    const count = await this.apply(ctx, state, options, kind, proposal);
    const forWater = proposal.values.some(
      (v) =>
        kind.units?.[v.field] !== undefined &&
        !state.done.includes(v.field) &&
        PER_HECTOLITRE.test(v.text),
    );
    await reply(
      (count > 0
        ? `🤖 Ti ho proposto ${count === 1 ? 'un campo' : `${count} campi`}: li vedi nel ` +
          'riepilogo con la loro provenienza. Ti chiedo il resto.'
        : more
          ? 'ℹ️ Nella frase non ho trovato altri campi da compilare: ti chiedo il resto.'
          : 'ℹ️ Non ho trovato campi sicuri nella frase: procediamo passo per passo.') +
        (forWater
          ? '\n⚠️ Nella frase c’è una dose per ettolitro: non la uso come quantità, serve quella ' +
            'per ettaro o quella totale.'
          : ''),
    );
    return this.ask(ctx, state, options, reply);
  }

  /** Applies a proposal: only the fields settled, never over an answer of the person. */
  private async apply(
    ctx: FieldBookContext,
    state: EntryState,
    options: FieldBookOptions,
    kind: SectorRecordKind,
    proposal: Proposal,
  ): Promise<number> {
    const proposed = (state.proposed ??= {});
    // A second sentence completes the first one, it does not replace it.
    const answered = new Set(
      state.done.filter(
        (k) => !proposed[k] || (proposal.source === 'text' && proposed[k].source === 'text'),
      ),
    );
    const settled = await settleProposal({
      kind,
      options,
      values: proposal.values,
      today: this.today(ctx),
      ...(typeof state.data.plotId === 'string' ? { plotId: state.data.plotId } : {}),
      answered,
      products: (q) => this.port.products(ctx.actor, kind.kind, q, ctx.via),
    });
    for (const f of settled) {
      if (proposed[f.key]) this.clear(state, kind, f.key);
      Object.assign(state.data, f.data);
      state.shown[f.key] = f.shown;
      if (!state.done.includes(f.key)) state.done.push(f.key);
      proposed[f.key] = { source: proposal.source, confidence: f.confidence };
    }
    const plot = proposal.values.find((v) => v.field === 'plot' && v.confidence >= MIN_CONFIDENCE);
    if (plot && !state.done.includes('plot')) state.plotSaid = plot.text.slice(0, MAX_NAME);
    state.sub = null;
    state.picks = [];
    (state.proposals ??= []).push({
      source: proposal.source,
      provider: proposal.provider,
      model: proposal.model,
      inputHash: proposal.inputHash,
      ocrConfidence: proposal.ocrConfidence,
      values: proposal.values.map((v) => ({
        field: v.field,
        value: settled.find((f) => f.key === v.field)?.shown ?? v.text,
        confidence: v.confidence,
      })),
    });
    if (!answered.has('product') && this.compareProducts(state, kind, proposal)) {
      return settled.filter((f) => f.key !== 'product').length;
    }
    return settled.length;
  }

  /**
   * Fase 4E-2: a photo received while an entry is in progress is read as the label of the
   * product. True when it was for the entry (handled here), false when no entry is in progress.
   */
  async photo(ctx: FieldBookContext, photo: FieldBookPhoto, reply: Reply): Promise<boolean> {
    const state = readState(await this.memory.getPendingEntry(ctx.actor.userId));
    if (!state || state.tenantId !== ctx.actor.tenantId) return false;
    if (state.expiresAt <= this.now().getTime()) return false;
    const options = await this.port.options(ctx.actor, ctx.via);
    if (!options) return false;
    const kind = this.kindOf(state, options);
    const productDone = state.done.includes('product') && !state.proposed?.product;
    if (!kind?.productLink) {
      await this.ask(
        ctx,
        state,
        options,
        reply,
        'La foto dell’etichetta serve per il prodotto di un trattamento o di una concimazione. ' +
          `Le altre foto si aggiungono ${inApp(ctx)}, dopo aver registrato la voce.`,
      );
      return true;
    }
    if (!options.ai || !this.port.readLabel) {
      await this.ask(
        ctx,
        state,
        options,
        reply,
        'La lettura delle etichette non è attiva per la tua azienda: scrivi il prodotto.',
      );
      return true;
    }
    if (productDone) {
      await this.ask(ctx, state, options, reply, 'Il prodotto l’hai già indicato tu.');
      return true;
    }
    let proposal: Proposal | null = null;
    try {
      proposal = await this.port.readLabel(ctx.actor, await photo.download(), ctx.via);
    } catch {
      proposal = null;
    }
    if (!proposal) {
      await this.ask(ctx, state, options, reply, `Etichetta: ${NOT_READ.toLowerCase()}`);
      return true;
    }
    if (photo.ref) state.photo = { ref: photo.ref, fileName: photo.fileName };
    const count = await this.apply(ctx, state, options, kind, proposal);
    if (state.productClash) {
      const { text, label } = state.products ?? {};
      await reply(
        `⚠️ Nella frase c’è «${text?.name}», ma l’etichetta è di «${label?.name}»: ti chiedo quale ` +
          'hai usato.',
      );
      await this.ask(ctx, state, options, reply);
      return true;
    }
    await reply(
      count > 0
        ? `🤖 Dall’etichetta: ${state.shown.product}. Controllalo nel riepilogo.`
        : 'ℹ️ Ho letto l’etichetta ma non ho trovato con certezza il prodotto nel catalogo: ' +
            'scrivilo tu.',
    );
    await this.ask(ctx, state, options, reply);
    return true;
  }

  private summary(ctx: FieldBookContext, state: EntryState, kind: SectorRecordKind): string {
    const lines = askedFields(kind)
      .filter((f) => state.shown[f.key] !== undefined)
      .map((f) => {
        const from = state.proposed?.[f.key];
        const note = from
          ? ` — 🤖 ${PROPOSAL_LABELS[from.source]}, affidabilità ${from.confidence >= 0.9 ? 'alta' : 'media'}`
          : '';
        return `• ${f.label}: ${state.shown[f.key]}${note}`;
      });
    return [
      `📒 Riepilogo — ${kind.label} per ${ctx.tenantName}`,
      ...lines,
      ...(state.proposed && Object.keys(state.proposed).length > 0
        ? ['', '🤖 = proposto dall’assistente IA: controllalo, o «✏️ Correggi un campo».']
        : []),
      '',
      `Note e foto si aggiungono ${inApp(ctx)}.`,
    ].join('\n');
  }
}
