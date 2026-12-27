import { permits } from '../../core/authz/authorization.service.js';
import { parseComplianceCommand } from '../../core/compliance/compliance.commands.js';
import { COMPLIANCE_CATEGORY_LABELS } from '../../core/compliance/compliance.service.js';
import { DuplicateDocumentError } from '../../core/documents/company-document.service.js';
import {
  AttachmentRejectedError,
  DuplicateAttachmentError,
} from '../../core/errors/attachment.errors.js';
import { featureEnabled, type Feature } from '../../core/features/features.js';
import { MemberAccessError } from '../../core/identity/member-access.service.js';
import {
  OrganizationChoiceRequiredError,
  type MembershipOption,
} from '../../core/identity/membership.service.js';
import {
  parsePracticeCommand,
  type PracticeCommand,
} from '../../core/practice/practice.commands.js';
import { TenantNotLinkedError } from '../../core/tenant/tenant.errors.js';
import {
  cleanTranscript,
  VOICE_MAX_BYTES,
  VOICE_MAX_SECONDS,
  VOICE_PER_HOUR,
  VoiceRateLimiter,
} from '../../core/voice/voice-input.js';
import { getModule } from '../../modules/registry.js';
import { errorLabel } from '../../shared/errors.js';
import {
  formatAttachmentRejection,
  formatAttachmentResult,
} from '../telegram/attachment.formatter.js';
import { handleDevState } from '../telegram/commands/devstate.command.js';
import { parseCommunicationsCommand } from '../telegram/communications.command.js';
import { executeComplianceCommand } from '../telegram/compliance.command.js';
import { formatPracticeCommandResult } from '../telegram/practice.command.formatter.js';
import {
  ARCHIVE_CHOICE_LABEL,
  formatAttachmentQuestion,
  parseAttachmentSelection,
  PENDING_FILE_TTL_MS,
  readPendingFile,
  resolveAttachmentTarget,
  type AttachmentCandidate,
  type PendingFile,
} from '../telegram/telegram.attachment-target.js';
import { mapTelegramErrorToMessage } from '../telegram/telegram.errors.js';
import { runtimeAwareExecute } from '../telegram/telegram.runtimeAware.js';

import {
  ChatLinkFlow,
  type ChannelLinkPort,
  type DemoPort,
  type InvitePort,
} from './chat-link.flow.js';
import { suggestCommand } from './command.typos.js';
import { InMemoryConversationMemory, type ConversationMemory } from './conversation.memory.js';
import { parseSpokenDeadline } from './deadline.sentence.js';
import {
  FieldBookFlow,
  fieldBookStart,
  type FieldBookContext,
  type FieldBookPort,
} from './field-book.flow.js';

import type { Principal } from '../../core/authz/authorization.service.js';
import type { CustomPermissions, Permission } from '../../core/authz/permissions.js';
import type { ComplianceService } from '../../core/compliance/compliance.service.js';
import type { CompanyCard } from '../../core/organization/company-card.service.js';
import type { PracticeApplicationService } from '../../core/practice/practice.application.service.js';
import type { Tenant } from '../../core/tenant/tenant.store.js';
import type { PracticeState } from '../../core/types/workflow.types.js';
import type { CommunicationsCommand } from '../telegram/communications.command.js';
import type { UserRole } from '@prisma/client';

/**
 * Channel-independent conversation logic shared by Telegram and WhatsApp: linking with an invite
 * code, identity, attachments with practice selection, deterministic commands (practices and
 * deadlines) and the AI interpreter. Channels only translate their messages into an
 * `InboundMessage` and send the replies back, so both behave the same way.
 */

export type ConversationIdentity = {
  tenantId: string;
  userId: string;
  role: UserRole;
  /** B2: the custom role of the membership, or null (the base role). */
  customPermissions: CustomPermissions | null;
  /** The AI asks before creating anything (see InboundMessage.confirmWrites). */
  confirmWrites?: boolean;
};

/** A file received on a channel; downloaded only once the target practice is known. */
export type InboundFile = {
  fileName: string;
  mimeType: string;
  fileSize?: number;
  /** Sent as a compressed photo (e.g. a Telegram photo): OCR works better on files. */
  compressedPhoto?: boolean;
  /** Caption sent with the file: a hint for the document type (kept while a practice is chosen). */
  hint?: string;
  /**
   * AGX-01: the channel's id of the file (Telegram file_id, WhatsApp media id), to download it
   * again after a restart while the person still has to answer.
   */
  ref?: string;
  download: () => Promise<Buffer>;
};

/** Fase c: a voice message, transcribed before it is handled like a written one. */
export type InboundVoice = {
  /** Seconds, when the channel says it before the download (Telegram does). */
  duration?: number;
  fileSize?: number;
  fileName: string;
  mimeType: string;
  download: () => Promise<Buffer>;
};

export type InboundMessage = {
  /** Sender identity on the channel: the Telegram user id or the WhatsApp phone number. */
  senderId: string;
  /** Message text, or the caption of a file. */
  text: string;
  file?: InboundFile;
  voice?: InboundVoice;
  /** SPE F5a: when it was sent, as the channel says: «ieri» is relative to it. */
  sentAt?: Date;
  /**
   * SinfonIA Mobile (M10): what the message would write (a practice, a deadline…) is shown and done
   * only after «sì». The chats and the Mini App run an exact command at once.
   */
  confirmWrites?: boolean;
};

export interface ChannelIdentityProvider {
  /**
   * Throws TenantNotLinkedError when the sender is not linked to any tenant, and
   * OrganizationChoiceRequiredError when they belong to several organizations.
   */
  resolve(senderId: string): Promise<{
    tenant: Tenant;
    userId: string;
    role: UserRole;
    customPermissions: CustomPermissions | null;
  }>;
  /** Loads an organization chosen among the memberships of an OrganizationChoiceRequiredError. */
  tenantFor?(tenantId: string): Promise<Tenant>;
}

/** A reply of the AI; `clarification` when it asked something instead of acting. */
export type ChatAnswer = {
  text: string;
  clarification?: { options: string[] };
  /** S02: a change of state the AI proposes; the chat asks «sì» before doing it. */
  confirmTransition?: { practiceId: string; nextState: PracticeState };
  /** With `confirmWrites`: the command that does what was asked, run after «sì». */
  confirmCommand?: string;
};

/** Fase 2A: what the chat says of a file kept in the archive. */
export type ArchivedDocument = {
  title: string;
  categoryLabel: string;
  ocrStatus: string;
  expiresOn: string | null;
};

export type ConversationDeps = {
  practiceService: Pick<PracticeApplicationService, 'executeCommand'> & {
    addAttachment?: PracticeApplicationService['addAttachment'];
    getMaxAttachmentBytes?: PracticeApplicationService['getMaxAttachmentBytes'];
    listPractices?: PracticeApplicationService['listPractices'];
  };
  complianceService?: Pick<ComplianceService, 'listDeadlines' | 'createDeadline' | 'closeDeadline'>;
  /** AGX-06: the person's practices with an open document request, proposed first for a file. */
  practicesWithOpenRequests?: (input: { tenantId: string; userId: string }) => Promise<string[]>;
  /**
   * Fase 2A: keeps a chat file in the company's archive (read, proposed, to be checked). Offered
   * among the choices for a file when the person may upload to the archive.
   */
  archiveDocument?: (
    actor: Principal,
    file: {
      fileName: string;
      content: Buffer;
      hint?: string;
      channel: string;
      allowDuplicate?: boolean;
    },
  ) => Promise<ArchivedDocument>;
  /** The AI for free text; a ChatAnswer also says when it asked a question back. */
  handleMessage: (input: string, identity: ConversationIdentity) => Promise<string | ChatAnswer>;
  /**
   * A1: confirms the data read from one of the person's documents as they are (corrections are
   * made in the dashboard).
   */
  confirmDocument?: (input: {
    tenantId: string;
    userId: string;
    practiceId: string;
    attachmentId: string;
  }) => Promise<void>;
  /**
   * H10: «parla con un operatore» records a request for the dashboard; `created: false` when the
   * person already has one still to be handled.
   */
  requestAssistance?: (input: {
    tenantId: string;
    userId: string;
    topic: AssistanceTopicChoice;
    channel: 'TELEGRAM' | 'WHATSAPP';
  }) => Promise<{ created: boolean; createdAt: Date }>;
  /** Fase 2E: whether the organization belongs to a network or received communications. */
  hasCommunications?: (tenantId: string) => Promise<boolean>;
  /** Fase 2D: «comunicazioni» and «letto <codice>» for what the networks sent. */
  communications?: (
    command: CommunicationsCommand,
    ctx: {
      tenantId: string;
      userId: string;
      role: UserRole;
      customPermissions: CustomPermissions | null;
    },
  ) => Promise<string>;
  /** Turns the scheduled export in chat on or off for the person (D5b); returns whether it changed. */
  scheduledExport?: (orgId: string, userId: string, enabled: boolean) => Promise<boolean>;
  /** AGX-12a: the card of the company («🏢 La mia azienda»), within the person's grants. */
  companyCard?: (actor: Principal) => Promise<CompanyCard>;
  /** AGX-12a: the full codes, for who manages the organization only (null otherwise); audited. */
  revealCompanyIdentifiers?: (
    actor: Principal,
    channel: string,
  ) => Promise<{ taxCode: string | null; vatNumber: string | null } | null>;
  /**
   * AGX-10 / MF7: the verified link (/accedi with a code by email). Absent where email login is
   * off: then nobody can link, since an organization's invite code no longer does.
   */
  channelLinks?: ChannelLinkPort;
  /** Staging only (DEMO_ACCESS): «/start demo» gives an account in the demo organization. */
  demoAccess?: DemoPort;
  /** Personal Telegram links: «/start i…» accepts an invitation, «/start l…» links one's own. */
  chatInvites?: InvitePort;
  /**
   * Fase 4E-1: the field book written step by step in chat («🌾 Quaderno», «nuovo trattamento»…),
   * through the same service as the dashboard and the Mini App.
   */
  fieldBook?: FieldBookPort;
  /**
   * Fase c: transcribes a voice message (and records its seconds as usage). Absent: voice
   * messages get the «not supported» answer.
   */
  transcribeVoice?: (input: {
    tenantId: string;
    userId: string;
    audio: Buffer;
    fileName: string;
    mimeType: string;
    /** The duration given by the channel, used for usage when the provider gives none. */
    duration?: number;
  }) => Promise<{ text: string; seconds: number }>;
  /** The hourly count of voice messages, shared with the dictation; its own one otherwise. */
  voiceLimiter?: VoiceRateLimiter;
  /** Defaults to process memory; production passes the database one. */
  memory?: ConversationMemory;
  log?: { info: (obj: unknown, msg?: string) => void; error: (obj: unknown, msg?: string) => void };
};

export type ChannelOptions = {
  /**
   * Channel name, used in logs and to keep users of different channels apart. `app`: the
   * assistant of the Telegram Mini App, where the person is already identified by the session.
   */
  name: 'telegram' | 'whatsapp' | 'app';
  identity: ChannelIdentityProvider;
  /** How the channel stores a sender id (WhatsApp: digits only); defaults to as it is. */
  normalizeSender?: (senderId: string) => string;
  /** Largest file the channel lets the bot download (Telegram: 20 MB). */
  maxDownloadBytes?: number;
  /** Added to the reply when a compressed photo gives a read that needs review. */
  compressedPhotoTip?: string;
  /**
   * Fase 5F-1: added when a compressed photo enters the archive, since the channel removed the
   * date and position it was taken at.
   */
  photoMetadataTip?: string;
  /** Address of the dashboard page of the documents to verify, for «Modifica» (A2). */
  reviewUrl?: string;
  /** The Telegram Mini App (https), offered by «/app» and after «/start». */
  miniAppUrl?: string;
  /** AGX-01: downloads a file again from its `ref`, for a file waiting across a restart. */
  downloadRef?: (ref: string) => () => Promise<Buffer>;
};

/** A button under a reply: pressing it is the same as writing `answer` (A2). */
export type ReplyButton = { label: string; answer: string };

export type ReplyOptions = {
  /** Buttons under the message (Telegram); other channels show the text only. */
  buttons?: ReplyButton[];
  /**
   * Shows the main menu at the bottom of the chat: the entries of the person (Fase 2E), or the
   * full menu with `true`.
   */
  menu?: boolean | ReplyButton[];
  /** A button that opens the Telegram Mini App (https only); other channels show the text. */
  webApp?: { label: string; url: string };
};

type Reply = (text: string, options?: ReplyOptions) => Promise<unknown>;

/** The main menu of the chat (A2): each entry is a command already understood by the bot. */
export const MENU_BUTTONS: ReplyButton[] = [
  { label: '📁 Le mie pratiche', answer: 'lista pratiche' },
  { label: '⏰ Le mie scadenze', answer: 'scadenze' },
  { label: '📎 I miei documenti', answer: 'documenti' },
  { label: '🏢 La mia azienda', answer: 'la mia azienda' },
  { label: '🙋 Operatore', answer: 'operatore' },
  { label: '❓ Aiuto', answer: 'aiuto' },
];

/** Fase 2E: entries shown only to some people. */
const COMMUNICATIONS_BUTTON: ReplyButton = { label: '📣 Comunicazioni', answer: 'comunicazioni' };
const SWITCH_ORG_BUTTON: ReplyButton = { label: '🔁 Cambia azienda', answer: 'azienda' };
/** Fase 4E-1: a new entry of the field book, step by step. */
const FIELD_BOOK_BUTTON: ReplyButton = { label: '🌾 Quaderno', answer: 'quaderno' };

/** Every entry a menu may have, to recognise a pressed one (also from an older menu). */
const ALL_MENU_BUTTONS: ReplyButton[] = [
  ...MENU_BUTTONS,
  COMMUNICATIONS_BUTTON,
  SWITCH_ORG_BUTTON,
  FIELD_BOOK_BUTTON,
];

/** What a person can do in chat, for the menu and the help (Fase 2E). */
export type ChatOffer = {
  deadlines: boolean;
  documents: boolean;
  assistance: boolean;
  /** The organization belongs to a network or received communications. */
  communications: boolean;
  /** The person works for more than one organization. */
  severalOrganizations: boolean;
  /** Fase 4E-1: the person may write in the field book in chat. */
  fieldBook?: boolean;
};

const FULL_OFFER: ChatOffer = {
  deadlines: true,
  documents: true,
  assistance: true,
  communications: false,
  severalOrganizations: false,
};

/** Fase 2E: the menu of a person, only with what is on for the organization. */
export function personalMenu(offer: ChatOffer): ReplyButton[] {
  const by = (answer: string) => MENU_BUTTONS.find((b) => b.answer === answer)!;
  return [
    by('lista pratiche'),
    ...(offer.fieldBook ? [FIELD_BOOK_BUTTON] : []),
    ...(offer.deadlines ? [by('scadenze')] : []),
    ...(offer.documents ? [by('documenti')] : []),
    ...(offer.communications ? [COMMUNICATIONS_BUTTON] : []),
    by('la mia azienda'),
    ...(offer.severalOrganizations ? [SWITCH_ORG_BUTTON] : []),
    ...(offer.assistance ? [by('operatore')] : []),
    by('aiuto'),
  ];
}

export type AssistanceTopicChoice = 'PRACTICE' | 'DOCUMENT' | 'DEADLINE' | 'OTHER';

/** «Parla con un operatore» (H10), also from the menu. */
const ASSISTANCE_COMMAND = /^(?:\/?operatore|parla con (?:un )?operatore|assistenza)[.!]?$/i;

/** The topics of a request, in the order of the buttons; a number or the word chooses one. */
const ASSISTANCE_TOPICS: Array<{ topic: AssistanceTopicChoice; label: string; word: RegExp }> = [
  { topic: 'PRACTICE', label: '📁 Una pratica', word: /pratic/ },
  { topic: 'DOCUMENT', label: '📄 Un documento', word: /document/ },
  { topic: 'DEADLINE', label: '⏰ Una scadenza', word: /scadenz/ },
  { topic: 'OTHER', label: '💬 Altro', word: /altro/ },
];

function parseAssistanceTopic(text: string): AssistanceTopicChoice | 'cancel' | null {
  const t = text.trim().toLowerCase();
  if (/^annull/.test(t)) return 'cancel';
  const byNumber = /^[1-4]$/.test(t) ? ASSISTANCE_TOPICS[Number(t) - 1] : undefined;
  if (byNumber) return byNumber.topic;
  if (t.split(/\s+/).length > 3) return null;
  return ASSISTANCE_TOPICS.find((o) => o.word.test(t))?.topic ?? null;
}

/** The question before creating a practice, where writing asks first. */
export const createPracticeQuestion = (name: string) => `❓ Creo la pratica «${name}»?`;

const YES_NO: ReplyButton[] = [
  { label: 'Sì', answer: 'sì' },
  { label: 'No', answer: 'no' },
];

/** Telegram limits the text of a button; longer options are cut, the answer stays whole. */
function buttonLabel(text: string): string {
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

// Most recent practices considered when choosing where a received file goes.
const ATTACHMENT_PRACTICE_LOOKUP_LIMIT = 20;

// A transition of someone else's practice waits this long for the person's confirmation (C2).
const TRANSITION_CONFIRMATION_MS = 5 * 60_000;
/** How long the question of the AI waits for its answer. */
const CLARIFICATION_MS = 10 * 60_000;
/** An answer to a question of the AI is short: a name, a few words. */
const MAX_ANSWER_LENGTH = 80;
const MAX_ANSWER_WORDS = 10;

function normalizedOption(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
const CONFIRMATION = /^(s[iì]|conferm[ao])[.!]?$/i;

function formatDay(date: Date): string {
  return date.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' });
}

type PendingTransition = {
  tenantId: string;
  practiceId: string;
  /** S05: a deletion waiting for «sì»; otherwise a transition to `nextState`. */
  kind?: 'transition' | 'delete' | 'cancel';
  nextState?: PracticeState;
  /** Fase 2B: the reason of a cancellation waiting for «sì». */
  reason?: string;
  expiresAt: number;
};

// Telegram compresses photos to 1280 px, which hurts OCR on small print (found in staging).
export const TELEGRAM_COMPRESSED_PHOTO_TIP =
  '\n\n💡 Per una lettura migliore invia il documento come File (📎 → File) invece che come ' +
  'Foto: Telegram comprime le foto.';

// Fase 5F-1: a Telegram photo loses its metadata (date taken, position); a file keeps them.
export const TELEGRAM_PHOTO_METADATA_TIP =
  '\n\n📍 Telegram toglie dalle foto la data e la posizione dello scatto. Se la foto serve come ' +
  'prova, inviala come File (📎 → File): così le conservo.';

/** Voice messages where transcription is not configured on the server. */
export const VOICE_NOT_SUPPORTED =
  '🎙️ I messaggi vocali non sono ancora supportati: scrivi la richiesta come testo.';

/** Round video notes are not transcribed. */
export const VIDEO_NOTE_NOT_SUPPORTED =
  '🎥 I videomessaggi non sono supportati: manda un vocale o scrivi la richiesta.';

/** Fase c: the limits and answers of voice messages. */
export { VOICE_MAX_BYTES, VOICE_MAX_SECONDS, VOICE_PER_HOUR };
export const VOICE_AI_OFF =
  '🎙️ I messaggi vocali funzionano con l’assistente IA, che non è attivo per la tua organizzazione: scrivi la richiesta come testo.';
export const VOICE_TOO_LONG =
  '🎙️ Il vocale è troppo lungo: al massimo 2 minuti. Mandane uno più breve o scrivi la richiesta.';
export const VOICE_TOO_MANY =
  '🎙️ Hai mandato molti vocali nell’ultima ora: per ora scrivi la richiesta come testo.';
export const VOICE_FAILED =
  '🎙️ Non sono riuscito a trascrivere il vocale: riprova tra poco o scrivi la richiesta come testo.';
export const VOICE_EMPTY = '🎙️ Nel vocale non ho sentito parole: riprova o scrivi la richiesta.';

const SCHEDULED_EXPORT_COMMAND = /^(attiva|disattiva)\s+export\s+pianificato$/i;
const ORG_COMMAND = /^\/?azienda(?:\s+(\d{1,2}))?$/i;
/** The Telegram Mini App: «/app», «app», «apri app». */
const APP_COMMAND = /^(?:\/app|app|apri (?:l'|la )?app|apri sinfonia)[.!]?$/i;
const CARD_COMMAND =
  /^(?:la mia azienda|scheda(?: dell')?(?: ?azienda)?|dati (?:della mia |dell')?azienda)[.!?]?$/i;
const REVEAL_COMMAND = /^mostra (?:i )?codici(?: per intero)?$/i;

const TYPE_LABELS: Record<CompanyCard['type'], string> = {
  COMPANY: 'Azienda',
  COOPERATIVE: 'Cooperativa',
  NETWORK: "Rete d'impresa",
  CONSORTIUM: 'Consorzio',
  TRADE_ASSOCIATION: 'Associazione di categoria',
  ASSOCIATION: 'Associazione',
  PROFESSIONAL_FIRM: 'Studio professionale',
  CAA: 'CAA',
  OTHER: 'Altro',
};

function daysText(daysLeft: number): string {
  if (daysLeft === 0) return 'oggi';
  if (daysLeft === 1) return 'domani';
  if (daysLeft > 0) return `tra ${daysLeft} giorni`;
  return daysLeft === -1 ? 'scaduta ieri' : `scaduta da ${-daysLeft} giorni`;
}

/** AGX-12a: the card in chat; the codes, when present, are already masked. */
export function formatCompanyCard(card: CompanyCard, role: UserRole): string {
  const lines = [`🏢 Lavori per ${card.name} come ${ROLE_LABELS[role]}.`, ''];
  lines.push(`Tipo: ${TYPE_LABELS[card.type]}`);
  if (card.municipality) lines.push(`Comune: ${card.municipality}`);
  if (card.sector) lines.push(`Settore: ${card.sector}`);
  if (card.networks.length > 0) lines.push(`Reti: ${card.networks.join(', ')}`);
  if (card.openPractices !== null) lines.push(`📁 Pratiche aperte: ${card.openPractices}`);
  if (card.nextDeadline) {
    const d = card.nextDeadline;
    const [y, m, day] = d.dueDate.split('-');
    lines.push(`⏰ Prossima scadenza: ${d.title}, ${day}/${m}/${y} (${daysText(d.daysLeft)})`);
  }
  if (card.identifiers) {
    lines.push('');
    lines.push(`Codice fiscale / CUAA: ${card.identifiers.taxCode ?? 'non inserito'}`);
    lines.push(`Partita IVA: ${card.identifiers.vatNumber ?? 'non inserita'}`);
  }
  return lines.join('\n');
}

const ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: 'amministratore',
  OPERATOR: 'operatore',
  MEMBER: 'collaboratore',
};

export function formatOrganizationChoice(options: MembershipOption[], activeId?: string | null) {
  const lines = options.map(
    (o, i) =>
      `${i + 1}. ${o.tenantName} (${ROLE_LABELS[o.role]})${o.tenantId === activeId ? ' ← attuale' : ''}`,
  );
  return [
    '🏢 Fai parte di più organizzazioni. Scegli con cui lavorare scrivendo «azienda» e il numero:',
    '',
    ...lines,
  ].join('\n');
}

function isGreeting(text: string): boolean {
  const t = text.toLowerCase().trim();
  if (t.startsWith('/')) return true;
  return ['ciao', 'hello', 'hi', 'help', 'start'].includes(t);
}

export function onboardingMessage(
  who: UserRole | { role: UserRole; customPermissions: CustomPermissions | null },
  /** The organization the person works for, named in the greeting. */
  orgName?: string,
  /** Fase 2E: only what is on for the organization; everything but communications by default. */
  offer: ChatOffer = FULL_OFFER,
): string {
  const person = typeof who === 'string' ? { role: who, customPermissions: null } : who;
  const of = orgName ? ` di ${orgName}` : '';
  const line = (on: boolean, text: string) => (on ? [`• ${text}`] : []);
  const common = [
    ...line(
      offer.fieldBook === true,
      'registrare nel quaderno di campagna trattamenti, concimazioni, irrigazioni e altro ' +
        '(scrivi "quaderno" o "nuovo trattamento")',
    ),
    ...line(offer.assistance, 'parlare con un operatore (scrivi "operatore")'),
    ...line(offer.documents, 'vedere i documenti delle pratiche (scrivi "documenti")'),
    '• vedere i dati della tua azienda (scrivi "la mia azienda")',
    ...line(
      offer.communications,
      'leggere le comunicazioni delle tue reti (scrivi "comunicazioni")',
    ),
    ...line(offer.severalOrganizations, 'cambiare l\'azienda per cui lavori (scrivi "azienda")'),
  ];
  if (permits(person, 'practice.transition')) {
    return [
      `👋 Ciao! Ti aiuto a gestire le pratiche${of}.`,
      '',
      'Puoi:',
      '• validarle',
      '• completarle',
      '• controllarne lo stato',
      ...line(
        offer.deadlines,
        'gestire le scadenze (DURC, sicurezza, bio, visite mediche, patentini)',
      ),
      ...common,
      '',
      'Prova a scrivere:',
      '"valida la pratica di Mario Rossi"',
      ...(offer.deadlines
        ? ['"scadenze" oppure "nuova scadenza durc 31/12/2026 DURC annuale"']
        : []),
    ].join('\n');
  }

  return [
    `👋 Ciao! Ti aiuto a gestire le tue pratiche${of}.`,
    '',
    'Puoi:',
    '• creare una pratica',
    '• controllare lo stato',
    '• chiedere aggiornamenti',
    ...line(offer.deadlines, 'vedere le tue scadenze (scrivi "scadenze")'),
    ...common,
    '',
    'Prova a scrivere:',
    '"crea pratica per Mario Rossi"',
  ].join('\n');
}

export class ConversationService {
  // AGX-01: the files waiting for an answer, with their download, in this process; what survives
  // a restart is the record in the conversation memory (see pendingFileOf).
  private readonly liveFiles = new Map<string, InboundFile>();
  // Transitions of practices of others waiting for «sì», by person (C2).
  private readonly pendingTransitions = new Map<string, PendingTransition>();
  // Commands suggested after a typing error, waiting for «sì», by person.
  private readonly pendingSuggestions = new Map<
    string,
    { tenantId: string; text: string; expiresAt: number; write?: true }
  >();
  // A1: documents just read with doubts, waiting for «conferma» from the person who sent them.
  private readonly pendingDocuments = new Map<
    string,
    { tenantId: string; practiceId: string; attachmentId: string; expiresAt: number }
  >();
  // The request the AI answered with a question, by person: a short reply completes it
  // («crea nuova pratica» → «come si chiama?» → «Scontrino 001»), instead of starting over.
  private readonly pendingClarifications = new Map<
    string,
    { tenantId: string; request: string; options: string[]; expiresAt: number }
  >();
  // H10: «operatore» asked, waiting for the topic of the request.
  private readonly pendingAssistance = new Map<string, { tenantId: string; expiresAt: number }>();
  /** Fase c: when each person sent their recent voice messages, for the hourly limit. */
  private readonly voiceLimiter: VoiceRateLimiter;

  /** Whether a text is a command this channel handles without the AI. */
  private isCommand(text: string): boolean {
    return (
      (Boolean(this.deps.scheduledExport) && SCHEDULED_EXPORT_COMMAND.test(text)) ||
      (Boolean(this.deps.complianceService) && parseComplianceCommand(text) !== null) ||
      (Boolean(this.deps.communications) && parseCommunicationsCommand(text) !== null) ||
      parsePracticeCommand(text) !== null
    );
  }

  /** Keeps what the person was shown, to be done when they answer «sì». */
  private awaitWrite(tenantId: string, userId: string, text: string): void {
    this.pendingSuggestions.set(userId, {
      tenantId,
      text,
      write: true,
      expiresAt: Date.now() + TRANSITION_CONFIRMATION_MS,
    });
  }

  /**
   * M10: what a message would write, said in words with the command that does it; without a command
   * it is a question back. Null: nothing to confirm here (reading, a refusal that the command says
   * by itself, or a change of state, cancellation or deletion, which always ask).
   */
  private writeToConfirm(
    text: string,
    actor: Principal,
  ): { text: string; command?: string } | null {
    const can = (feature: Feature | null, permission: Permission) =>
      (!feature || featureEnabled(actor.disabledFeatures, feature)) && permits(actor, permission);
    const practice = parsePracticeCommand(text);
    if (practice?.type === 'CREATE_PRACTICE' && can(null, 'practice.create')) {
      return { text: createPracticeQuestion(practice.payload.name), command: text };
    }
    if (this.deps.scheduledExport && SCHEDULED_EXPORT_COMMAND.test(text)) {
      return { text: `❓ Vuoi eseguire «${text}»? Vale per la chat di Telegram.`, command: text };
    }
    if (!this.deps.complianceService || !can('deadlines', 'compliance.manage')) return null;
    const exact = parseComplianceCommand(text);
    if (exact?.type === 'CLOSE_DEADLINE') {
      return {
        text: `❓ Vuoi chiudere la scadenza ${exact.payload.code}? Non riceverai altri promemoria.`,
        command: text,
      };
    }
    const spoken = parseSpokenDeadline(text);
    if (!spoken) return null;
    if ('missing' in spoken) {
      return {
        text: '📅 Per quale giorno? Ripeti la richiesta con la data, ad esempio «nuova scadenza DURC il 31 dicembre».',
      };
    }
    const command = parseComplianceCommand(spoken.command);
    if (command?.type !== 'CREATE_DEADLINE') return null;
    return {
      text:
        `❓ Registro questa scadenza?\n📌 ${spoken.title}\n` +
        `🗓️ ${spoken.day}${spoken.past ? ' (è già passata)' : ''} · ${COMPLIANCE_CATEGORY_LABELS[command.payload.category]}`,
      command: spoken.command,
    };
  }
  private readonly memory: ConversationMemory;

  /** AGX-01: keeps a file waiting for the person's answer, in this process and in the memory. */
  private async savePendingFile(
    tenantId: string,
    userId: string,
    file: InboundFile,
    record: Omit<PendingFile, 'channel' | 'tenantId' | 'file' | 'expiresAt'>,
  ): Promise<void> {
    this.liveFiles.set(userId, file);
    const stored: PendingFile = {
      ...record,
      channel: this.channel.name,
      tenantId,
      file: {
        ref: file.ref,
        fileName: file.fileName,
        mimeType: file.mimeType,
        fileSize: file.fileSize,
        hint: file.hint,
        compressedPhoto: file.compressedPhoto,
      },
      expiresAt: Date.now() + PENDING_FILE_TTL_MS,
    };
    await this.memory.setPendingFile(tenantId, userId, stored);
  }

  private async clearPendingFile(tenantId: string, userId: string): Promise<void> {
    this.liveFiles.delete(userId);
    await this.memory.setPendingFile(tenantId, userId, null);
  }

  /**
   * The file waiting for this person in this organization and channel, with a way to download it:
   * from this process, or again from the channel after a restart. `lost` when the record is there
   * but the file can no longer be downloaded (the person sends it again).
   */
  private async pendingFileOf(
    tenantId: string,
    userId: string,
  ): Promise<{ record: PendingFile; file: InboundFile } | 'lost' | null> {
    const record = readPendingFile(await this.memory.getPendingFile(userId));
    if (!record || record.channel !== this.channel.name) return null;
    if (record.tenantId !== tenantId || record.expiresAt <= Date.now()) {
      await this.clearPendingFile(tenantId, userId);
      return null;
    }
    const live = this.liveFiles.get(userId);
    if (live) return { record, file: live };
    if (record.file.ref && this.channel.downloadRef) {
      return {
        record,
        file: { ...record.file, download: this.channel.downloadRef(record.file.ref) },
      };
    }
    await this.clearPendingFile(tenantId, userId);
    return 'lost';
  }

  constructor(
    private readonly deps: ConversationDeps,
    private readonly channel: ChannelOptions,
  ) {
    this.memory = deps.memory ?? new InMemoryConversationMemory();
    this.voiceLimiter = deps.voiceLimiter ?? new VoiceRateLimiter();
    this.fieldBookFlow = deps.fieldBook ? new FieldBookFlow(this.memory, deps.fieldBook) : null;
    this.linkFlow = new ChatLinkFlow(
      deps.channelLinks,
      channel.name === 'telegram' ? 'TELEGRAM' : 'WHATSAPP',
      async (result) => {
        const names = result.organizations.map((o) => o.name);
        const first = result.organizations[0];
        const tenant = first
          ? await this.channel.identity.tenantFor?.(first.orgId).catch(() => null)
          : null;
        return (
          `✅ Account collegato${names.length > 0 ? ` a ${names.join(', ')}` : ''}.\n\n` +
          getModule(tenant?.module).welcome
        );
      },
      Date.now,
      {
        ...(deps.demoAccess ? { demo: deps.demoAccess } : {}),
        ...(deps.chatInvites ? { invites: deps.chatInvites } : {}),
        ...(channel.miniAppUrl ? { miniAppUrl: channel.miniAppUrl } : {}),
      },
    );
  }

  private readonly linkFlow: ChatLinkFlow;
  private readonly fieldBookFlow: FieldBookFlow | null;

  async handle(message: InboundMessage, reply: Reply): Promise<void> {
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const text = message.text;
    if (!text && !message.file && !message.voice) return;

    try {
      await this.process(message, reply, requestId);
    } catch (err) {
      this.deps.log?.error(
        { error: errorLabel(err), requestId, channel: this.channel.name },
        'Conversation handler error',
      );
      let replyText: string;
      try {
        replyText = mapTelegramErrorToMessage(err);
      } catch {
        replyText = '⚠️ Si è verificato un problema temporaneo. Riprova tra poco.';
      }
      try {
        await reply(replyText);
      } catch (sendErr) {
        this.deps.log?.error(
          { error: errorLabel(sendErr), requestId, channel: this.channel.name },
          'Failed to send error reply',
        );
      }
    }
  }

  /**
   * A person in several organizations works in the one they chose («azienda N»), kept in the
   * conversation memory. Returns the identity to continue with, or null when the reply is done.
   */
  private async chooseOrganization(
    choice: OrganizationChoiceRequiredError,
    orgCommand: RegExpExecArray | null,
    reply: Reply,
  ): Promise<Awaited<ReturnType<ChannelIdentityProvider['resolve']>> | null> {
    const active = await this.memory.getActiveOrg(choice.userId);
    if (orgCommand?.[1]) {
      const picked = choice.options[Number(orgCommand[1]) - 1];
      if (!picked) {
        await reply(formatOrganizationChoice(choice.options, active));
        return null;
      }
      await this.memory.setActiveOrg(choice.userId, picked.tenantId);
      await reply(`✅ Ora lavori per ${picked.tenantName} come ${ROLE_LABELS[picked.role]}.`);
      return null;
    }
    const current = choice.options.find((o) => o.tenantId === active);
    if (!current || orgCommand || !this.channel.identity.tenantFor) {
      await reply(formatOrganizationChoice(choice.options, current?.tenantId));
      return null;
    }
    return {
      tenant: await this.channel.identity.tenantFor(current.tenantId),
      userId: choice.userId,
      role: current.role,
      customPermissions: current.customPermissions,
    };
  }

  /**
   * Fase c: the text of a voice message, or null after answering why there is none. The audio stays
   * in memory; neither it nor the text goes to the logs.
   */
  private async transcribe(
    voice: InboundVoice,
    ctx: { tenantId: string; userId: string; aiOn: boolean; reply: Reply; requestId: string },
  ): Promise<string | null> {
    const { reply } = ctx;
    const transcribeVoice = this.deps.transcribeVoice;
    if (!transcribeVoice) {
      await reply(VOICE_NOT_SUPPORTED);
      return null;
    }
    if (!ctx.aiOn) {
      await reply(VOICE_AI_OFF);
      return null;
    }
    if ((voice.duration ?? 0) > VOICE_MAX_SECONDS || (voice.fileSize ?? 0) > VOICE_MAX_BYTES) {
      await reply(VOICE_TOO_LONG);
      return null;
    }
    if (!this.voiceLimiter.take(ctx.userId)) {
      await reply(VOICE_TOO_MANY);
      return null;
    }
    let text: string;
    try {
      const audio = await voice.download();
      if (audio.length > VOICE_MAX_BYTES) {
        await reply(VOICE_TOO_LONG);
        return null;
      }
      const result = await transcribeVoice({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        audio,
        fileName: voice.fileName,
        mimeType: voice.mimeType,
        ...(voice.duration !== undefined ? { duration: voice.duration } : {}),
      });
      text = cleanTranscript(result.text);
    } catch (err: unknown) {
      // The HTTP status of a refusal (e.g. a format not accepted), never the audio or the text.
      const status = (err as { status?: unknown } | null)?.status;
      this.deps.log?.error(
        {
          error: errorLabel(err),
          ...(typeof status === 'number' ? { status } : {}),
          requestId: ctx.requestId,
          channel: this.channel.name,
        },
        'Voice transcription failed',
      );
      await reply(VOICE_FAILED);
      return null;
    }
    if (!text) {
      await reply(VOICE_EMPTY);
      return null;
    }
    return text;
  }

  private async process(message: InboundMessage, reply: Reply, requestId: string): Promise<void> {
    const { deps } = this;
    const menuEntry = ALL_MENU_BUTTONS.find((b) => b.label === message.text.trim());
    const text = menuEntry ? menuEntry.answer : message.text;
    const trimmed = text.trim();
    const lower = trimmed.toLowerCase();

    // AGX-10: /accedi, /collegamenti, /scollega and their answers, before the person is known
    // (not in the app: its session already says who the person is).
    if (!message.file && !message.voice && this.channel.name !== 'app') {
      const sender = this.channel.normalizeSender?.(message.senderId) ?? message.senderId;
      if (await this.linkFlow.handle(sender, trimmed, reply)) return;
    }

    const orgCommand = ORG_COMMAND.exec(trimmed);
    let identity: Awaited<ReturnType<ChannelIdentityProvider['resolve']>>;
    // Fase 2E: who works for several organizations gets «Cambia azienda» in the menu.
    let severalOrganizations = false;
    try {
      identity = await this.channel.identity.resolve(message.senderId);
      // AGX-12a: with the card available, «azienda» shows it (below, once the actor is known).
      if (orgCommand && !deps.companyCard) {
        await reply(`🏢 Lavori per ${identity.tenant.name}.`);
        return;
      }
    } catch (err: unknown) {
      if (err instanceof TenantNotLinkedError) {
        await reply(this.linkFlow.notLinkedText());
        return;
      }
      if (!(err instanceof OrganizationChoiceRequiredError)) throw err;
      const chosen = await this.chooseOrganization(err, orgCommand, reply);
      if (!chosen) return;
      identity = chosen;
      severalOrganizations = err.options.length > 1;
    }

    const tenant = identity.tenant;
    const dbUser = {
      id: identity.userId,
      role: identity.role,
      customPermissions: identity.customPermissions,
    };
    // A03 and B2: who acts, with the functions the platform turned off for the organization and
    // the custom role of the membership.
    const actor = {
      tenantId: tenant.id,
      userId: dbUser.id,
      role: dbUser.role,
      disabledFeatures: tenant.disabledFeatures,
      customPermissions: dbUser.customPermissions,
    };
    const featureOn = (feature: Feature) => featureEnabled(tenant.disabledFeatures, feature);
    const FEATURE_OFF = 'ℹ️ Questa funzione non è attiva per la tua organizzazione.';

    // Fase c: a voice message becomes the text it says, shown back, then handled as if written.
    if (message.voice) {
      const heard = await this.transcribe(message.voice, {
        tenantId: tenant.id,
        userId: dbUser.id,
        aiOn: featureOn('ai_chat'),
        reply,
        requestId,
      });
      if (heard === null) return;
      await reply(`🎙️ Ho capito: «${heard}»`);
      await this.process(
        {
          senderId: message.senderId,
          text: heard,
          ...(message.sentAt ? { sentAt: message.sentAt } : {}),
        },
        reply,
        requestId,
      );
      return;
    }
    // SinfonIA Mobile shares the assistant of the Mini App: what it writes says so (M10d).
    const via = message.confirmWrites ? 'mobile' : this.channel.name;
    // Fase 2E: what this person can do in chat, for the menu and the help (asked only then).
    const offer = async (): Promise<ChatOffer> => ({
      deadlines:
        Boolean(deps.complianceService) &&
        featureOn('deadlines') &&
        permits(dbUser, 'compliance.read'),
      documents: featureOn('documents') && permits(dbUser, 'attachment.read'),
      assistance:
        Boolean(deps.requestAssistance) &&
        featureOn('assistance') &&
        permits(dbUser, 'assistance.request'),
      communications:
        Boolean(deps.communications && deps.hasCommunications) &&
        permits(dbUser, 'communications.read') &&
        (await deps.hasCommunications!(tenant.id)),
      severalOrganizations,
      fieldBook: this.fieldBookFlow ? await this.fieldBookFlow.available(actor, via) : false,
    });

    // Fase 4E-1: the field book step by step. A new entry starts with «quaderno» or «nuovo
    // trattamento»; while one is in progress, text answers it, and a command closes it.
    const downloadRef = this.channel.downloadRef;
    const flowCtx: FieldBookContext = {
      actor,
      tenantName: tenant.name,
      via,
      ...(message.sentAt ? { sentAt: message.sentAt } : {}),
      ...(this.channel.miniAppUrl ? { miniAppUrl: this.channel.miniAppUrl } : {}),
      ...(downloadRef ? { download: (ref: string) => downloadRef(ref)() } : {}),
    };
    // Fase 4E-2: a photo sent while an entry is in progress is the label of its product.
    if (
      this.fieldBookFlow &&
      message.file &&
      (message.file.fileSize === undefined ||
        message.file.fileSize <= (this.channel.maxDownloadBytes ?? Infinity)) &&
      (await this.fieldBookFlow.photo(flowCtx, message.file, reply))
    ) {
      return;
    }
    if (this.fieldBookFlow && !message.file) {
      const start = fieldBookStart(trimmed);
      if (start) {
        await this.fieldBookFlow.start(flowCtx, start.kind, reply);
        return;
      }
      if (menuEntry || orgCommand || this.isCommand(trimmed)) {
        await this.fieldBookFlow.interrupt(flowCtx, reply);
      } else if (await this.fieldBookFlow.answer(flowCtx, trimmed, reply)) {
        return;
      }
    }

    // AGX-12a: the card of the company, read only and without the AI.
    if ((orgCommand || CARD_COMMAND.test(trimmed)) && deps.companyCard) {
      const card = await deps.companyCard(actor);
      const masked = card.identifiers;
      const canReveal =
        Boolean(deps.revealCompanyIdentifiers) &&
        masked !== null &&
        (masked.taxCode !== null || masked.vatNumber !== null);
      await reply(
        formatCompanyCard(card, dbUser.role),
        canReveal
          ? { buttons: [{ label: '🔓 Mostra per intero', answer: 'mostra codici' }] }
          : undefined,
      );
      return;
    }
    if (REVEAL_COMMAND.test(trimmed) && deps.revealCompanyIdentifiers) {
      const codes = await deps.revealCompanyIdentifiers(actor, this.channel.name);
      if (!codes) {
        await reply('🔒 Solo gli amministratori vedono codice fiscale e partita IVA.');
        return;
      }
      await reply(
        `Codice fiscale / CUAA: ${codes.taxCode ?? 'non inserito'}\n` +
          `Partita IVA: ${codes.vatNumber ?? 'non inserita'}\n\n` +
          'Per modificarli usa Impostazioni nella dashboard.',
      );
      return;
    }

    // Downloads the file and attaches it to the chosen practice (OCR included).
    const uploadToPractice = async (
      file: InboundFile,
      practice: AttachmentCandidate,
      allowDuplicate = false,
    ) => {
      if (!deps.practiceService.addAttachment) return;
      try {
        const content = await file.download();
        const uploadResult = await deps.practiceService.addAttachment({
          tenantId: tenant.id,
          userId: dbUser.id,
          practiceId: practice.id,
          fileName: file.fileName,
          mimeType: file.mimeType,
          content,
          hint: file.hint,
          allowDuplicate,
          channel: this.channel.name,
        });
        await this.memory.setLastPractice(tenant.id, dbUser.id, practice.id);

        // Read with doubts: the person can confirm the data at once (A1, H9).
        const askConfirmation =
          Boolean(deps.confirmDocument) &&
          uploadResult.attachment.ocrStatus === 'COMPLETED' &&
          uploadResult.ocrResult?.reviewRequired === true;
        if (askConfirmation) {
          this.pendingDocuments.set(dbUser.id, {
            tenantId: tenant.id,
            practiceId: practice.id,
            attachmentId: uploadResult.attachment.id,
            expiresAt: Date.now() + CLARIFICATION_MS,
          });
        }
        const answered = uploadResult.fulfilledRequest;
        await reply(
          `📁 Pratica: ${practice.name}\n` +
            formatAttachmentResult(uploadResult.attachment.ocrStatus, uploadResult.ocrResult) +
            // AGX-06: the file answered a request of the practice.
            (answered
              ? `\n📎 Ho risposto alla richiesta: ${answered.expectedLabel ?? `«${answered.message}»`}.`
              : '') +
            (askConfirmation
              ? '\nSe i dati sono giusti rispondi «conferma»; per correggerli usa la dashboard ' +
                '(«Da verificare»).'
              : '') +
            (file.compressedPhoto && uploadResult.ocrResult?.reviewRequired
              ? (this.channel.compressedPhotoTip ?? '')
              : ''),
          askConfirmation
            ? {
                buttons: [
                  { label: '✅ Conferma', answer: 'conferma' },
                  { label: '✏️ Modifica', answer: 'modifica' },
                ],
              }
            : undefined,
        );
      } catch (uploadErr) {
        if (uploadErr instanceof AttachmentRejectedError) {
          await reply(formatAttachmentRejection(uploadErr));
          return;
        }
        // AGX-01: the same file again; sent only if the person says so.
        if (uploadErr instanceof DuplicateAttachmentError) {
          await this.savePendingFile(tenant.id, dbUser.id, file, {
            stage: 'duplicate',
            candidates: [],
            suggested: false,
            practice,
          });
          await reply(
            `⚠️ ${uploadErr.message}\nLo carico di nuovo nella pratica «${practice.name}»?`,
            { buttons: YES_NO },
          );
          return;
        }
        deps.log?.error({ error: errorLabel(uploadErr), requestId }, 'Attachment upload error');
        await reply(
          "⚠️ Si è verificato un errore durante l'acquisizione del documento. Riprova più tardi.",
        );
      }
    };

    // Fase 2A: the company's archive as a place for a chat file, besides the practices.
    const archiveOn =
      Boolean(deps.archiveDocument) && featureOn('documents') && permits(dbUser, 'document.create');
    const uploadToArchive = async (file: InboundFile, allowDuplicate = false) => {
      if (!deps.archiveDocument) return;
      try {
        const content = await file.download();
        const doc = await deps.archiveDocument(actor, {
          fileName: file.fileName,
          content,
          hint: file.hint,
          channel: this.channel.name,
          allowDuplicate,
        });
        const [y, m, d] = (doc.expiresOn ?? '').split('-');
        await reply(
          `📁 Messo nell'archivio dell'azienda: «${doc.title}»\n` +
            `Categoria proposta: ${doc.categoryLabel}` +
            (doc.expiresOn ? `\nScadenza letta: ${d}/${m}/${y}` : '') +
            (doc.ocrStatus === 'PENDING'
              ? '\n⏳ La lettura del documento è in corso.'
              : doc.ocrStatus === 'FAILED'
                ? '\n⚠️ Non sono riuscito a leggerlo: i dati li inserirà una persona.'
                : '') +
            '\nÈ da verificare: categoria, date e dati li conferma una persona nella dashboard ' +
            '(«Archivio»).' +
            (file.compressedPhoto ? (this.channel.photoMetadataTip ?? '') : ''),
        );
      } catch (err) {
        if (err instanceof AttachmentRejectedError) {
          await reply(formatAttachmentRejection(err));
          return;
        }
        if (err instanceof DuplicateDocumentError) {
          await this.savePendingFile(tenant.id, dbUser.id, file, {
            stage: 'duplicate',
            candidates: [],
            suggested: false,
            archive: true,
          });
          await reply(`⚠️ ${err.message}\nLo metto di nuovo nell'archivio?`, { buttons: YES_NO });
          return;
        }
        deps.log?.error({ error: errorLabel(err), requestId }, 'Archive upload error');
        await reply(
          "⚠️ Si è verificato un errore durante l'acquisizione del documento. Riprova più tardi.",
        );
      }
    };

    if (message.file) {
      if (!featureOn('documents')) {
        await reply(FEATURE_OFF);
        return;
      }
      const file = message.file;
      // Reject oversized files before asking anything or downloading them.
      const maxBytes = Math.min(
        deps.practiceService.getMaxAttachmentBytes?.() ?? Infinity,
        this.channel.maxDownloadBytes ?? Infinity,
      );
      if (file.fileSize !== undefined && file.fileSize > maxBytes) {
        await reply(
          formatAttachmentRejection(
            new AttachmentRejectedError('ATTACHMENT_TOO_LARGE', 'File too large'),
          ),
        );
        return;
      }

      const practices = deps.practiceService.listPractices
        ? await deps.practiceService.listPractices({
            tenantId: tenant.id,
            userId: dbUser.id,
            limit: ATTACHMENT_PRACTICE_LOOKUP_LIMIT,
          })
        : [];
      const requested = deps.practicesWithOpenRequests
        ? await deps.practicesWithOpenRequests({ tenantId: tenant.id, userId: dbUser.id })
        : [];
      const target = resolveAttachmentTarget(practices, text, requested);

      if (target.type === 'none' && archiveOn) {
        // AGX-01: never kept without the person saying where, even when only the archive is left.
        await this.savePendingFile(tenant.id, dbUser.id, file, {
          stage: 'choose',
          candidates: [],
          suggested: true,
          archive: true,
        });
        await reply(formatAttachmentQuestion([], true, true), {
          buttons: [
            { label: "✅ Sì, nell'archivio", answer: 'sì' },
            { label: 'Annulla', answer: 'annulla' },
          ],
        });
        return;
      }
      if (target.type === 'none') {
        await reply(
          '📄 Ho ricevuto il tuo file, ma non ho trovato nessuna pratica a cui associarlo.\nCrea prima una pratica (es. "crea pratica Mario Rossi") e poi rimanda il file.',
        );
        return;
      }
      // AGX-01: always asked, even when only one practice is possible.
      await this.savePendingFile(tenant.id, dbUser.id, file, {
        stage: 'choose',
        candidates: target.candidates,
        suggested: target.suggested,
        ...(archiveOn ? { archive: true } : {}),
      });
      await reply(formatAttachmentQuestion(target.candidates, target.suggested, archiveOn), {
        buttons: [
          ...target.candidates.map((c, i) => ({
            label:
              target.suggested && i === 0 ? `✅ Sì, ${buttonLabel(c.name)}` : buttonLabel(c.name),
            answer: String(i + 1),
          })),
          ...(archiveOn
            ? [{ label: ARCHIVE_CHOICE_LABEL, answer: String(target.candidates.length + 1) }]
            : []),
          { label: 'Annulla', answer: 'annulla' },
        ],
      });
      return;
    }

    const pending = await this.pendingFileOf(tenant.id, dbUser.id);
    if (pending === 'lost') {
      await reply('⌛ Non riesco più a recuperare il file che avevi inviato: mandalo di nuovo.');
      return;
    }
    if (
      pending?.record.stage === 'duplicate' &&
      pending.record.archive &&
      !pending.record.practice
    ) {
      await this.clearPendingFile(tenant.id, dbUser.id);
      if (CONFIRMATION.test(trimmed) && archiveOn) {
        await uploadToArchive(pending.file, true);
        return;
      }
      await reply("Ok, il file non è stato messo di nuovo nell'archivio.");
      if (!this.isCommand(trimmed)) return;
    } else if (pending?.record.stage === 'duplicate' && pending.record.practice) {
      await this.clearPendingFile(tenant.id, dbUser.id);
      if (CONFIRMATION.test(trimmed)) {
        await uploadToPractice(pending.file, pending.record.practice, true);
        return;
      }
      await reply('Ok, il file non è stato caricato di nuovo.');
      if (!this.isCommand(trimmed)) return;
    } else if (pending) {
      const { candidates, suggested } = pending.record;
      const archive = pending.record.archive === true && archiveOn;
      const selection = parseAttachmentSelection(
        trimmed,
        candidates.length + (archive ? 1 : 0),
        suggested,
      );
      if (selection === 'cancel') {
        await this.clearPendingFile(tenant.id, dbUser.id);
        await reply('Ok, il file non è stato associato a nessuna pratica.');
        return;
      }
      if (archive && selection === candidates.length + 1) {
        await this.clearPendingFile(tenant.id, dbUser.id);
        await uploadToArchive(pending.file);
        return;
      }
      const chosen = typeof selection === 'number' ? candidates[selection - 1] : null;
      if (chosen) {
        await this.clearPendingFile(tenant.id, dbUser.id);
        await uploadToPractice(pending.file, chosen);
        return;
      }
    }

    // The topic of a request to an operator; anything else drops the question and goes on.
    const pendingAssistance = this.pendingAssistance.get(dbUser.id);
    if (pendingAssistance) {
      this.pendingAssistance.delete(dbUser.id);
      const choice = parseAssistanceTopic(trimmed);
      if (choice === 'cancel') {
        await reply('Ok, nessuna richiesta inviata.');
        return;
      }
      if (
        choice &&
        deps.requestAssistance &&
        pendingAssistance.tenantId === tenant.id &&
        pendingAssistance.expiresAt > Date.now()
      ) {
        const result = await deps.requestAssistance({
          tenantId: tenant.id,
          userId: dbUser.id,
          topic: choice,
          channel: this.channel.name === 'telegram' ? 'TELEGRAM' : 'WHATSAPP',
        });
        await reply(
          result.created
            ? '✅ Richiesta inviata. Un operatore la vedrà nella dashboard e ti contatterà.'
            : `⏳ Hai già una richiesta di assistenza aperta dal ${formatDay(result.createdAt)}: ` +
                'un operatore ti contatterà.',
        );
        return;
      }
    }

    if (ASSISTANCE_COMMAND.test(trimmed) && deps.requestAssistance) {
      if (!featureOn('assistance')) {
        await reply(FEATURE_OFF);
        return;
      }
      if (!permits(dbUser, 'assistance.request')) {
        await reply('🔒 Non puoi inviare richieste di assistenza.');
        return;
      }
      this.pendingAssistance.set(dbUser.id, {
        tenantId: tenant.id,
        expiresAt: Date.now() + CLARIFICATION_MS,
      });
      await reply(
        '🙋 Su cosa ti serve aiuto? Scegli un argomento:\n' +
          ASSISTANCE_TOPICS.map((o, i) => `${i + 1}. ${o.label}`).join('\n') +
          '\n\nUn operatore vedrà la richiesta nella dashboard e ti contatterà.',
        {
          buttons: [
            ...ASSISTANCE_TOPICS.map((o) => ({ label: o.label, answer: o.label })),
            { label: 'Annulla', answer: 'annulla' },
          ],
        },
      );
      return;
    }

    // A document just read with doubts: «conferma» or «sì» confirms its data; anything else leaves
    // it to be verified later in the dashboard.
    const pendingDocument = this.pendingDocuments.get(dbUser.id);
    if (pendingDocument) {
      this.pendingDocuments.delete(dbUser.id);
      if (
        CONFIRMATION.test(trimmed) &&
        deps.confirmDocument &&
        pendingDocument.tenantId === tenant.id &&
        pendingDocument.expiresAt > Date.now()
      ) {
        await deps.confirmDocument({
          tenantId: tenant.id,
          userId: dbUser.id,
          practiceId: pendingDocument.practiceId,
          attachmentId: pendingDocument.attachmentId,
        });
        await reply('✅ Dati del documento confermati.');
        return;
      }
      if (/^modifica$/i.test(trimmed)) {
        await reply(
          '✏️ Puoi correggere i dati dalla dashboard, nella pagina «Da verificare»' +
            (this.channel.reviewUrl ? `:\n${this.channel.reviewUrl}` : '.'),
        );
        return;
      }
    }

    // Any message answers a pending confirmation: «sì» executes it, anything else cancels it.
    const pendingTransition = this.pendingTransitions.get(dbUser.id);
    if (pendingTransition) {
      this.pendingTransitions.delete(dbUser.id);
      if (
        pendingTransition.tenantId === tenant.id &&
        pendingTransition.expiresAt > Date.now() &&
        CONFIRMATION.test(trimmed)
      ) {
        const confirmed: PracticeCommand =
          pendingTransition.kind === 'cancel' && pendingTransition.reason
            ? {
                type: 'CONFIRM_CANCEL',
                payload: {
                  practiceId: pendingTransition.practiceId,
                  reason: pendingTransition.reason,
                },
              }
            : pendingTransition.kind === 'delete' || !pendingTransition.nextState
              ? { type: 'CONFIRM_DELETE', payload: { practiceId: pendingTransition.practiceId } }
              : {
                  type: 'CONFIRM_TRANSITION',
                  payload: {
                    practiceId: pendingTransition.practiceId,
                    nextState: pendingTransition.nextState,
                  },
                };
        const result = await deps.practiceService.executeCommand(confirmed, actor, {
          channel: this.channel.name,
        });
        await reply(formatPracticeCommandResult(result));
        return;
      }
      if (CONFIRMATION.test(trimmed)) {
        await reply('⌛ La richiesta è scaduta: ripeti il comando.');
        return;
      }
      await reply('Ok, operazione annullata.');
      if (!parsePracticeCommand(trimmed) && !parseComplianceCommand(trimmed)) return;
    }

    // A command suggested after a typing error, waiting for «sì»; any other message drops it.
    const pendingSuggestion = this.pendingSuggestions.get(dbUser.id);
    if (pendingSuggestion) {
      this.pendingSuggestions.delete(dbUser.id);
      if (CONFIRMATION.test(trimmed)) {
        if (pendingSuggestion.tenantId !== tenant.id || pendingSuggestion.expiresAt <= Date.now()) {
          await reply('⌛ La richiesta è scaduta: ripeti il comando.');
          return;
        }
        await this.process(
          { senderId: message.senderId, text: pendingSuggestion.text },
          reply,
          requestId,
        );
        return;
      }
      if (pendingSuggestion.write && /^no[.!]?$/i.test(trimmed)) {
        await reply('Ok, non ho registrato nulla.');
        return;
      }
    }

    // M10: from the phone, what would be written is shown first and done only after «sì».
    if (message.confirmWrites) {
      const asked = this.writeToConfirm(trimmed, actor);
      if (asked) {
        this.pendingClarifications.delete(dbUser.id);
        if (asked.command) this.awaitWrite(tenant.id, dbUser.id, asked.command);
        await reply(asked.text, asked.command ? { buttons: YES_NO } : undefined);
        return;
      }
    }

    // The answer to a question of the AI completes the request it asked about. Commands, greetings,
    // a choice among the offered options and long sentences are new requests instead.
    const clarification = this.pendingClarifications.get(dbUser.id);
    if (clarification) {
      this.pendingClarifications.delete(dbUser.id);
      const isOption = clarification.options.some(
        (o) => normalizedOption(o) === normalizedOption(trimmed),
      );
      const isAnswer =
        clarification.tenantId === tenant.id &&
        clarification.expiresAt > Date.now() &&
        !isOption &&
        trimmed.length <= MAX_ANSWER_LENGTH &&
        trimmed.split(/\s+/).length <= MAX_ANSWER_WORDS &&
        !trimmed.startsWith('/') &&
        !CONFIRMATION.test(trimmed) &&
        !isGreeting(trimmed) &&
        !this.isCommand(trimmed) &&
        !suggestCommand(trimmed, (candidate) => this.isCommand(candidate));
      if (isAnswer) {
        await this.process(
          {
            senderId: message.senderId,
            text: `${clarification.request} ${trimmed}`,
            ...(message.confirmWrites ? { confirmWrites: true } : {}),
          },
          reply,
          requestId,
        );
        return;
      }
    }

    // Typing errors in a command: a certain one on a read-only command is corrected at once,
    // anything else is asked first. Never applied to sentences, which go to the AI.
    const suggestion = suggestCommand(trimmed, (candidate) => this.isCommand(candidate));
    if (suggestion) {
      if (suggestion.readOnly && suggestion.distance === 1) {
        await reply(`🔎 Ho inteso «${suggestion.phrase}».`);
        await this.process(
          { senderId: message.senderId, text: suggestion.corrected },
          reply,
          requestId,
        );
        return;
      }
      this.pendingSuggestions.set(dbUser.id, {
        tenantId: tenant.id,
        text: suggestion.corrected,
        expiresAt: Date.now() + TRANSITION_CONFIRMATION_MS,
      });
      await reply(
        `❓ Intendevi «${suggestion.corrected}»? Rispondi «sì» per eseguirlo, ` +
          'oppure scrivi di nuovo la richiesta.',
        { buttons: YES_NO },
      );
      return;
    }

    const communicationsCommand = deps.communications ? parseCommunicationsCommand(trimmed) : null;
    if (communicationsCommand && deps.communications) {
      await reply(
        await deps.communications(communicationsCommand, {
          tenantId: tenant.id,
          userId: dbUser.id,
          role: dbUser.role,
          customPermissions: dbUser.customPermissions,
        }),
      );
      return;
    }

    const scheduledExport = SCHEDULED_EXPORT_COMMAND.exec(trimmed);
    if (scheduledExport && deps.scheduledExport) {
      const enabled = scheduledExport[1].toLowerCase() === 'attiva';
      try {
        const changed = await deps.scheduledExport(tenant.id, dbUser.id, enabled);
        await reply(
          enabled
            ? changed
              ? "✅ Riceverai qui l'export pianificato delle pratiche dell'azienda.\n" +
                '⚠️ Il file resterà nella cronologia di questa chat e sul telefono. ' +
                'Per smettere scrivi «disattiva export pianificato».'
              : "Ricevi già l'export pianificato."
            : changed
              ? "Ok, non riceverai più l'export pianificato."
              : "Non ricevevi l'export pianificato.",
        );
      } catch (err: unknown) {
        if (!(err instanceof MemberAccessError)) throw err;
        await reply("🔒 Solo gli amministratori possono ricevere l'export pianificato.");
      }
      return;
    }

    const complianceCommand = deps.complianceService ? parseComplianceCommand(trimmed) : null;
    if (complianceCommand && deps.complianceService) {
      await reply(
        await executeComplianceCommand(complianceCommand, {
          complianceService: deps.complianceService,
          tenantId: tenant.id,
          userId: dbUser.id,
          role: dbUser.role,
          disabledFeatures: tenant.disabledFeatures,
          customPermissions: dbUser.customPermissions,
        }),
      );
      return;
    }

    const command = parsePracticeCommand(trimmed);
    if (command) {
      // C2: the caller's own practices by default; the organization only with explicit commands.
      const result = await deps.practiceService.executeCommand(command, actor, {
        channel: this.channel.name,
      });
      if (result.type === 'confirm_transition') {
        this.pendingTransitions.set(dbUser.id, {
          tenantId: tenant.id,
          practiceId: result.practice.id,
          kind: 'transition',
          nextState: result.nextState,
          expiresAt: Date.now() + TRANSITION_CONFIRMATION_MS,
        });
      }
      if (result.type === 'confirm_delete') {
        this.pendingTransitions.set(dbUser.id, {
          tenantId: tenant.id,
          practiceId: result.practice.id,
          kind: 'delete',
          expiresAt: Date.now() + TRANSITION_CONFIRMATION_MS,
        });
      }
      if (result.type === 'confirm_cancel') {
        this.pendingTransitions.set(dbUser.id, {
          tenantId: tenant.id,
          practiceId: result.practice.id,
          kind: 'cancel',
          reason: result.reason,
          expiresAt: Date.now() + TRANSITION_CONFIRMATION_MS,
        });
      }
      await reply(
        formatPracticeCommandResult(result),
        result.type === 'confirm_transition' ||
          result.type === 'confirm_delete' ||
          result.type === 'confirm_cancel'
          ? { buttons: YES_NO }
          : undefined,
      );
      return;
    }

    if (lower === '/devstate' || lower === '/devreset') {
      if (process.env.NODE_ENV !== 'development') return;
      await runtimeAwareExecute({ reply }, async () => {
        if (lower === '/devreset') {
          await this.memory.reset(dbUser.id);
          await reply('🧹 Dev state reset complete.');
          return;
        }
        await handleDevState({ reply: async (runtimeReport) => void (await reply(runtimeReport)) });
      });
      return;
    }

    // «Aiuto» (also from the menu) always explains what the bot does.
    if (/^(aiuto|\/help)$/i.test(trimmed)) {
      const can = await offer();
      await reply(onboardingMessage(dbUser, tenant.name, can), { menu: personalMenu(can) });
      return;
    }

    if (APP_COMMAND.test(trimmed)) {
      await reply(
        this.channel.miniAppUrl
          ? '📱 Apri SinfonIA: pratiche, documenti e scadenze in un colpo d’occhio.'
          : 'L’app di SinfonIA non è ancora disponibile qui: continua pure in chat.',
        this.channel.miniAppUrl
          ? { webApp: { label: '📱 Apri SinfonIA', url: this.channel.miniAppUrl } }
          : undefined,
      );
      return;
    }

    if (lower.startsWith('/start') || isGreeting(text)) {
      const firstTime = await this.memory.markOnboarded(tenant.id, dbUser.id);
      const can = await offer();
      await reply(
        firstTime
          ? onboardingMessage(dbUser, tenant.name, can)
          : `👋 Bentornato! Lavori per ${tenant.name}. Come posso aiutarti?`,
        { menu: personalMenu(can) },
      );
      // The Mini App, when available, right after the greeting of /start.
      if (this.channel.miniAppUrl && lower.startsWith('/start')) {
        await reply('📱 Oppure apri l’app di SinfonIA:', {
          webApp: { label: '📱 Apri SinfonIA', url: this.channel.miniAppUrl },
        });
      }
      return;
    }

    // Defensive layer: never let a slash command reach the AI pipeline.
    if (trimmed.startsWith('/')) {
      await reply(onboardingMessage(dbUser, tenant.name, await offer()));
      return;
    }

    // A03: with the AI off, free text gets the list of commands instead of an interpretation.
    if (!featureOn('ai_chat')) {
      const can = await offer();
      await reply(
        `ℹ️ L'assistente IA non è attivo per la tua organizzazione: usa i comandi.\n\n${onboardingMessage(dbUser, tenant.name, can)}`,
        { menu: personalMenu(can) },
      );
      return;
    }

    const raw = await deps.handleMessage(text, {
      tenantId: tenant.id,
      userId: dbUser.id,
      role: dbUser.role,
      customPermissions: dbUser.customPermissions,
      ...(message.confirmWrites ? { confirmWrites: true } : {}),
    });
    const answer: ChatAnswer = typeof raw === 'string' ? { text: raw } : raw;
    // S02: a change of state proposed by the AI is done only after «sì».
    if (answer.confirmTransition) {
      this.pendingTransitions.set(dbUser.id, {
        tenantId: tenant.id,
        practiceId: answer.confirmTransition.practiceId,
        kind: 'transition',
        nextState: answer.confirmTransition.nextState,
        expiresAt: Date.now() + TRANSITION_CONFIRMATION_MS,
      });
      await reply(answer.text, { buttons: YES_NO });
      return;
    }
    if (answer.confirmCommand) {
      this.awaitWrite(tenant.id, dbUser.id, answer.confirmCommand);
      await reply(answer.text, { buttons: YES_NO });
      return;
    }
    if (answer.clarification) {
      this.pendingClarifications.set(dbUser.id, {
        tenantId: tenant.id,
        request: trimmed.slice(0, 300),
        options: answer.clarification.options,
        expiresAt: Date.now() + CLARIFICATION_MS,
      });
    }
    const options = answer.clarification?.options ?? [];
    await reply(
      answer.text,
      options.length > 0
        ? { buttons: options.map((o) => ({ label: buttonLabel(o), answer: o })) }
        : undefined,
    );
  }
}
