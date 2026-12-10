import type { FoodLotUnit } from './foodLots';
import type { FoodLotState } from './foodSafety';

/**
 * Fase 7C-3b-1 (AGR-07): withdrawals («ritiro»: the product has not reached the consumer) and
 * recalls («richiamo»: it has). SinfonIA tells nobody: people record whom they told and what they
 * sent to the authority.
 */

export type FoodRecallKind = 'WITHDRAWAL' | 'RECALL';
export type FoodRecallState = 'OPEN' | 'CLOSED';
export type FoodRecallDestination = 'DESTROYED' | 'RETURNED_TO_SUPPLIER' | 'REWORKED' | 'OTHER';
export type FoodRecallChannel = 'PHONE' | 'EMAIL' | 'PEC' | 'IN_PERSON' | 'OTHER';
export type FoodRecallNoticeKind = 'CUSTOMER' | 'PUBLIC';

export const RECALL_KIND_LABELS: Record<FoodRecallKind, string> = {
  WITHDRAWAL: 'Ritiro',
  RECALL: 'Richiamo',
};

export const RECALL_KIND_HINTS: Record<FoodRecallKind, string> = {
  WITHDRAWAL: 'il prodotto non è ancora arrivato al consumatore',
  RECALL: 'il prodotto è già arrivato al consumatore',
};

export const RECALL_STATE_LABELS: Record<FoodRecallState, string> = {
  OPEN: 'Aperto',
  CLOSED: 'Chiuso',
};

export const RECALL_DESTINATION_LABELS: Record<FoodRecallDestination, string> = {
  DESTROYED: 'Distrutto',
  RETURNED_TO_SUPPLIER: 'Reso al fornitore',
  REWORKED: 'Rilavorato',
  OTHER: 'Altro (descritto nelle note)',
};

export const RECALL_CHANNEL_LABELS: Record<FoodRecallChannel, string> = {
  PHONE: 'Telefono',
  EMAIL: 'Email',
  PEC: 'PEC',
  IN_PERSON: 'Di persona',
  OTHER: 'Altro',
};

export const RECALL_EVENT_LABELS: Record<string, string> = {
  OPENED: 'Aperto',
  LOT_ADDED: 'Lotto aggiunto',
  LOT_BLOCKED: 'Lotto bloccato',
  LOT_VOIDED: 'Lotto tolto',
  ESCALATED: 'Diventato richiamo',
  DEADLINE: 'Termine scritto',
  NOTICE: 'Avviso registrato',
  NOTICE_VOIDED: 'Avviso annullato',
  AUTHORITY: 'Comunicazione all’autorità',
  AUTHORITY_VOIDED: 'Comunicazione annullata',
  CLOSED: 'Chiuso',
};

/** «R 3/2026». */
export const recallNumber = (r: { year: number; number: number }) => `R ${r.number}/${r.year}`;
export const recallName = (r: { kind: FoodRecallKind; year: number; number: number }) =>
  `${RECALL_KIND_LABELS[r.kind]} ${recallNumber(r)}`;

export type FoodRecallSummary = {
  id: string;
  year: number;
  number: number;
  kind: FoodRecallKind;
  state: FoodRecallState;
  reason: string;
  supplierLot: string | null;
  openedAt: string;
  closedAt: string | null;
  deadlineOn: string | null;
  lots: Array<{ id: string; code: string }>;
  toNotify: number;
  authoritySent: boolean;
};

export type FoodRecallCandidate = {
  lot: { id: string; code: string; product: string; state: FoodLotState; unit: FoodLotUnit };
  via: { id: string; code: string };
};

type Who = {
  by: string | null;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
};
type Doc = { id: string; title: string | null } | null;

export type FoodRecallRecipient = {
  key: string;
  kind: FoodRecallNoticeKind;
  customerName: string | null;
  customerVat: string | null;
  shipments: Array<{ lotCode: string; shippedOn: string; quantity: string; unit: FoodLotUnit }>;
  noticeIds: string[];
};

export type FoodRecallDetail = FoodRecallSummary & {
  supplierVat: string | null;
  deadlineSource: string | null;
  outcome: string | null;
  destination: FoodRecallDestination | null;
  destinationNotes: string | null;
  openedBy: string | null;
  closedBy: string | null;
  lotRows: Array<
    Who & {
      id: string;
      lot: { id: string; code: string; product: string; state: FoodLotState; unit: FoodLotUnit };
      via: { id: string; code: string } | null;
      createdAt: string;
    }
  >;
  proposed: FoodRecallCandidate[];
  recipients: FoodRecallRecipient[];
  notices: Array<
    Who & {
      id: string;
      kind: FoodRecallNoticeKind;
      customerName: string | null;
      customerVat: string | null;
      notifiedOn: string;
      notifiedBy: string;
      channel: FoodRecallChannel | null;
      document: Doc;
      notes: string | null;
    }
  >;
  authorities: Array<
    Who & {
      id: string;
      authority: string;
      sentOn: string;
      sentBy: string;
      document: Doc;
      notes: string | null;
    }
  >;
  deadline: {
    id: string;
    dueDate: string;
    status: 'OPEN' | 'CLOSED';
    certainty: 'CONFIRMED' | 'TO_VERIFY' | 'INFORMATIONAL';
  } | null;
  events: Array<{
    id: string;
    eventType: string;
    kind: FoodRecallKind;
    state: FoodRecallState;
    note: string | null;
    by: string | null;
    createdAt: string;
  }>;
  warnings: string[];
};

export type FoodRecallToNotify = {
  id: string;
  year: number;
  number: number;
  kind: FoodRecallKind;
  reason: string;
  lots: string[];
  toNotify: Array<{ kind: FoodRecallNoticeKind; customerName: string | null }>;
};

/** Where a recall starts from: lots chosen in a lot or in the search by a supplier's lot. */
export type FoodRecallStart = {
  lotIds: string[];
  supplierLot?: string | null;
  supplierVat?: string | null;
};
