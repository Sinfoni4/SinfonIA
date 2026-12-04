import { ApiError, describeError } from './client';
import { hectares } from './land';

/** Fase 5A: the CAP campaigns of a company, as the API returns them. */

export type PacCampaignState =
  'DRAFT' | 'COLLECTING' | 'CHECKING' | 'READY' | 'DELIVERED' | 'TO_INTEGRATE' | 'CLOSED';

export type PacRequestStatus = 'REQUESTED' | 'EVALUATING' | 'EXCLUDED';

export type PacInterventionType = 'DIRECT_PAYMENT' | 'ECOSCHEME' | 'RURAL_DEVELOPMENT' | 'OTHER';

export const PAC_REQUEST_STATUS_LABELS: Record<PacRequestStatus, string> = {
  REQUESTED: 'Richiesto',
  EVALUATING: 'In valutazione',
  EXCLUDED: 'Escluso',
};

export const PAC_INTERVENTION_TYPE_LABELS: Record<PacInterventionType, string> = {
  DIRECT_PAYMENT: 'Pagamento diretto',
  ECOSCHEME: 'Ecoschema',
  RURAL_DEVELOPMENT: 'Sviluppo rurale',
  OTHER: 'Altro',
};

export const PAC_STATE_LABELS: Record<PacCampaignState, string> = {
  DRAFT: 'Bozza',
  COLLECTING: 'Raccolta dati',
  CHECKING: 'In verifica',
  READY: 'Pronta per la consegna',
  DELIVERED: 'Consegnata',
  TO_INTEGRATE: 'Da integrare',
  CLOSED: 'Chiusa',
};

export type CampaignSummary = {
  id: string;
  year: number;
  state: PacCampaignState;
  stateLabel: string;
  payingAgency: string | null;
  interventions: number;
  area: number;
  deliveredAt: string | null;
};

export type PacSurface = {
  id: string;
  plotId: string;
  plotName: string;
  crop: string | null;
  area: number;
};

export type CampaignLine = {
  id: string;
  interventionId: string | null;
  code: string;
  name: string;
  status: PacRequestStatus;
  statusLabel: string;
  notes: string | null;
  verified: boolean;
  own: boolean;
  area: number;
  surfaces: PacSurface[];
};

export type PacCheck =
  | { code: 'NO_PAYING_AGENCY' }
  | { code: 'INTERVENTION_UNVERIFIED'; interventionId: string; label: string }
  | { code: 'INTERVENTION_OUT_OF_YEAR'; interventionId: string; label: string }
  | {
      code: 'SURFACE_OVER_PLOT';
      interventionId: string;
      label: string;
      plotId: string;
      plotName: string;
      area: number;
      plotArea: number;
    }
  | { code: 'PLOT_ARCHIVED'; plotId: string; plotName: string }
  | { code: 'PLOT_WITHOUT_TENURE'; plotId: string; plotName: string; parcels: string[] }
  | { code: 'CHECKLIST_OPEN'; count: number }
  | { code: 'CHECKLIST_TO_VERIFY'; count: number };

export type CampaignEvent = {
  id: string;
  fromState: PacCampaignState | null;
  toState: PacCampaignState;
  reason: string | null;
  documentId: string | null;
  changedBy: string | null;
  byDelegation: boolean;
  createdAt: string;
};

export type Campaign = CampaignSummary & {
  notes: string | null;
  editable: boolean;
  next: Array<{ state: PacCampaignState; label: string; reason: boolean; document: boolean }>;
  delivery: { id: string; title: string } | null;
  lines: CampaignLine[];
  checks: PacCheck[];
  events: CampaignEvent[];
  practices: Array<{ id: string; name: string; status: string }> | null;
};

export type PacIntervention = {
  id: string;
  code: string;
  name: string;
  type: PacInterventionType;
  typeLabel: string;
  fromYear: number | null;
  toYear: number | null;
  sourceUrl: string | null;
  notes: string | null;
  verified: boolean;
  own: boolean;
  archivedAt: string | null;
};

export type PacPlot = { id: string; name: string; area: number };

export type CropPlanProposal = {
  version: number | null;
  approvedAt: string | null;
  lines: Array<{ plotId: string; plotName: string; crop: string; area: number }>;
};

/** What may be wrong, in Italian. */
export function describePacCheck(c: PacCheck): string {
  switch (c.code) {
    case 'NO_PAYING_AGENCY':
      return 'Manca l’organismo pagatore';
    case 'INTERVENTION_UNVERIFIED':
      return `${c.label}: intervento non verificato dalla piattaforma`;
    case 'INTERVENTION_OUT_OF_YEAR':
      return `${c.label}: secondo il catalogo non vale per questa campagna`;
    case 'SURFACE_OVER_PLOT':
      return `${c.label}, ${c.plotName}: superficie ${hectares(c.area)}, più dell’appezzamento oggi (${hectares(c.plotArea)})`;
    case 'PLOT_ARCHIVED':
      return `${c.plotName}: appezzamento archiviato`;
    case 'PLOT_WITHOUT_TENURE':
      return `${c.plotName}: nessun titolo di conduzione nell’anno per ${c.parcels.join(', ')}`;
    case 'CHECKLIST_OPEN':
      return c.count === 1
        ? 'Un adempimento che si applica non è ancora fatto'
        : `${c.count} adempimenti che si applicano non sono ancora fatti`;
    case 'CHECKLIST_TO_VERIFY':
      return c.count === 1
        ? 'Un adempimento è da verificare'
        : `${c.count} adempimenti sono da verificare`;
  }
}

// --- Fase 5C: the checklist of a campaign ---------------------------------------------------------

export type PacOutcome = 'APPLIES' | 'NOT_APPLICABLE' | 'TO_VERIFY';
export type PacChecklistStatus = 'TO_DO' | 'DONE' | 'NOT_RELEVANT';

export const PAC_OUTCOME_LABELS: Record<PacOutcome, string> = {
  APPLIES: 'Si applica',
  TO_VERIFY: 'Da verificare',
  NOT_APPLICABLE: 'Non si applica',
};

export const PAC_CHECKLIST_STATUS_LABELS: Record<PacChecklistStatus, string> = {
  TO_DO: 'Da fare',
  DONE: 'Fatto',
  NOT_RELEVANT: 'Non pertinente',
};

export type ChecklistEvidence = {
  label: string;
  /** Fase 5D-1: without it (verified) the campaign cannot be «pronta». */
  critical: boolean;
  required: boolean;
  state: 'MISSING' | 'TO_VERIFY' | 'PRESENT';
  documents: Array<{
    linkId: string;
    documentId: string;
    title: string | null;
    verification: 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
    archived: boolean;
  }>;
};

/** Fase 5D-1: what a rule is about. */
export type PacRuleScope =
  | 'CONDITIONALITY'
  | 'SOCIAL_CONDITIONALITY'
  | 'ECOSCHEME'
  | 'RURAL_COMMITMENT'
  | 'APPLICATION'
  | 'OTHER_OBLIGATION';

export const PAC_RULE_SCOPE_LABELS: Record<PacRuleScope, string> = {
  CONDITIONALITY: 'Condizionalità (CGO e BCAA)',
  SOCIAL_CONDITIONALITY: 'Condizionalità sociale',
  ECOSCHEME: 'Ecoschema',
  RURAL_COMMITMENT: 'Impegno di sviluppo rurale',
  APPLICATION: 'Adempimento della domanda',
  OTHER_OBLIGATION: 'Altro obbligo (non PAC)',
};
export const PAC_RULE_SCOPES = Object.keys(PAC_RULE_SCOPE_LABELS) as PacRuleScope[];

export type PacQuestionType = 'boolean' | 'number' | 'choice';
export type PacAnswer = boolean | number | string;

export const PAC_QUESTION_TYPE_LABELS: Record<PacQuestionType, string> = {
  boolean: 'Sì / no',
  number: 'Numero',
  choice: 'Scelta da un elenco',
};

export type PacQuestion = {
  id: string;
  text: string;
  type: PacQuestionType;
  unit: string | null;
  options: string[];
  showIf: { question: string; equals: PacAnswer } | null;
};

export type ChecklistQuestion = PacQuestion & {
  shown: boolean;
  answer: PacAnswer | null;
  answerText: string | null;
};

export type PacBlocker = { itemId: string; ruleCode: string; title: string; evidence: string[] };

export type ChecklistItem = {
  id: string;
  ruleCode: string;
  ruleVersion: number;
  title: string;
  scope: PacRuleScope;
  scopeLabel: string;
  reference: string | null;
  questions: ChecklistQuestion[];
  summary: string | null;
  sources: Array<{ url: string | null; reference: string | null; publishedOn: string | null }>;
  certainty: 'CONFIRMED' | 'PROBABLE' | 'TO_VERIFY';
  certaintyLabel: string;
  outcome: PacOutcome;
  outcomeLabel: string;
  effective: PacOutcome;
  effectiveLabel: string;
  reasons: Array<{ text: string; value: boolean | null }>;
  missing: string[];
  decision: { outcome: PacOutcome; reason: string | null; by: string | null; at: string } | null;
  status: PacChecklistStatus;
  statusLabel: string;
  statusReason: string | null;
  statusBy: string | null;
  statusAt: string | null;
  deadline: { text: string; date: string; certainty: 'CONFIRMED' | 'TO_VERIFY' } | null;
  evidence: ChecklistEvidence[];
  change: { kind: 'RULE' | 'DATA'; at: string } | null;
  removed: boolean;
};

export type ChecklistEvent = {
  id: string;
  kind: string;
  ruleCode: string | null;
  ruleVersion: number | null;
  fromValue: string | null;
  toValue: string | null;
  reason: string | null;
  changedBy: string | null;
  byDelegation: boolean;
  createdAt: string;
};

export type Checklist = {
  campaignId: string;
  year: number;
  frozen: boolean;
  editable: boolean;
  evaluatedOn: string;
  items: ChecklistItem[];
  counts: { applies: number; toVerify: number; notApplicable: number; open: number };
  blocking: PacBlocker[];
  events: ChecklistEvent[];
};

const VALUE_LABELS: Record<string, string> = {
  ...PAC_OUTCOME_LABELS,
  ...PAC_CHECKLIST_STATUS_LABELS,
};

/** One line of the history of a checklist, in Italian. */
export function describeChecklistEvent(e: ChecklistEvent): string {
  const rule = e.ruleCode ? `${e.ruleCode}${e.ruleVersion ? ` v${e.ruleVersion}` : ''}` : '';
  const value = (v: string | null) => (v ? (VALUE_LABELS[v] ?? v) : '');
  const why = e.reason ? `: ${e.reason}` : '';
  switch (e.kind) {
    case 'ADDED':
      return `${rule} entra nella checklist (${value(e.toValue)})`;
    case 'CHANGED':
      return `${rule}: ${value(e.fromValue)} → ${value(e.toValue)}${why}`;
    case 'REMOVED':
      return `${rule} esce dalla checklist${why}`;
    case 'DECIDED':
      return `${rule}: decisione «${value(e.toValue)}»${why}`;
    case 'STATUS':
      return `${rule}: ${value(e.fromValue)} → ${value(e.toValue)}${why}`;
    case 'EVIDENCE_LINKED':
      return `${rule}: collegato un documento a «${e.toValue ?? ''}»`;
    case 'EVIDENCE_UNLINKED':
      return `${rule}: tolto un documento da «${e.fromValue ?? ''}»`;
    case 'NOTIFIED':
      return 'Avvisati gli amministratori del cambio delle regole';
    case 'ANSWERED':
      return `${rule}: risposta a «${e.reason ?? ''}» ${e.toValue ? `«${e.toValue}»` : 'tolta'}${
        e.fromValue ? ` (prima «${e.fromValue}»)` : ''
      }`;
    default:
      return `${rule} ${e.kind}`;
  }
}

/** «2020–2027», «dal 2023», «fino al 2027», or «tutte». */
export function yearsText(i: { fromYear: number | null; toYear: number | null }): string {
  if (i.fromYear && i.toYear) return `${i.fromYear}–${i.toYear}`;
  if (i.fromYear) return `dal ${i.fromYear}`;
  if (i.toYear) return `fino al ${i.toYear}`;
  return 'tutte le campagne';
}

/** Fase 5D-1: the questions asked, given the answers (as the server decides it). */
export function shownQuestionIds(
  questions: readonly PacQuestion[],
  answers: Record<string, PacAnswer | null | undefined>,
): Set<string> {
  const shown = new Set<string>();
  for (const q of questions) {
    if (
      !q.showIf ||
      (shown.has(q.showIf.question) && answers[q.showIf.question] === q.showIf.equals)
    ) {
      shown.add(q.id);
    }
  }
  return shown;
}

/**
 * The errors of the CAP pages: the server explains its own refusals in Italian (a campaign that
 * cannot be «pronta», a version that cannot be published…), so they are shown as they are.
 */
export function describePacError(err: unknown): string {
  return err instanceof ApiError && err.code.startsWith('PAC_') && err.message
    ? err.message
    : describeError(err);
}
