import { ApiError, describeError } from './client';
import { hectares } from './land';

import type { DocumentPhoto } from './documents';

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
  | { code: 'CHECKLIST_TO_VERIFY'; count: number }
  | { code: 'NONCONFORMITY_OPEN'; count: number }
  | { code: 'ACTION_LATE'; count: number }
  | { code: 'REQUEST_OPEN'; count: number }
  | { code: 'ANOMALY_OPEN'; count: number; overdue: number };

export type CampaignEvent = {
  id: string;
  fromState: PacCampaignState | null;
  toState: PacCampaignState;
  reason: string | null;
  documentId: string | null;
  /** Fase 5E-1: the package whose receipt proved the delivery (missing on older APIs). */
  packageId?: string | null;
  changedBy: string | null;
  byDelegation: boolean;
  createdAt: string;
};

export type Campaign = CampaignSummary & {
  notes: string | null;
  editable: boolean;
  next: Array<{ state: PacCampaignState; label: string; reason: boolean; document: boolean }>;
  delivery: { id: string; title: string } | null;
  /** Fase 5E-1: the receipt of a delivery package as the proof (missing on older APIs). */
  deliveryPackage?: { id: string; recipientName: string; receivedAt: string | null } | null;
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
    case 'NONCONFORMITY_OPEN':
      return c.count === 1
        ? 'Una non conformità è ancora aperta'
        : `${c.count} non conformità sono ancora aperte`;
    case 'ACTION_LATE':
      return c.count === 1
        ? 'Un’azione correttiva è in ritardo'
        : `${c.count} azioni correttive sono in ritardo`;
    case 'REQUEST_OPEN':
      return c.count === 1
        ? 'Una richiesta aspetta la risposta dell’azienda'
        : `${c.count} richieste aspettano la risposta dell’azienda`;
    case 'ANOMALY_OPEN': {
      const open =
        c.count === 1 ? 'Un’anomalia è ancora aperta' : `${c.count} anomalie sono ancora aperte`;
      if (c.overdue === 0) return open;
      return `${open} (${c.overdue === 1 ? 'una scaduta' : `${c.overdue} scadute`})`;
    }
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
  | 'OTHER_OBLIGATION'
  // Fase 7B-1: the rules on waste (same console).
  | 'WASTE_REGISTRATION'
  | 'WASTE_REGISTER'
  | 'WASTE_FIR'
  | 'WASTE_MUD'
  | 'WASTE_OTHER';

export const PAC_RULE_SCOPE_LABELS: Record<PacRuleScope, string> = {
  CONDITIONALITY: 'Condizionalità (CGO e BCAA)',
  SOCIAL_CONDITIONALITY: 'Condizionalità sociale',
  ECOSCHEME: 'Ecoschema',
  RURAL_COMMITMENT: 'Impegno di sviluppo rurale',
  APPLICATION: 'Adempimento della domanda',
  OTHER_OBLIGATION: 'Altro obbligo (non PAC)',
  WASTE_REGISTRATION: 'Iscrizione al RENTRI',
  WASTE_REGISTER: 'Registro di carico e scarico',
  WASTE_FIR: 'Formulario (FIR)',
  WASTE_MUD: 'Dichiarazione MUD',
  WASTE_OTHER: 'Altro obbligo sui rifiuti',
};
/** The scopes of the rules of the CAP (those on waste are another list). */
export const PAC_RULE_SCOPES = (Object.keys(PAC_RULE_SCOPE_LABELS) as PacRuleScope[]).filter(
  (s) => !s.startsWith('WASTE_'),
);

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
  /** Fase 5D-2A: the periodic verification the rule asks for (missing on an older backend). */
  review?: {
    everyMonths: number;
    last: { date: string; outcome: PacCheckOutcome } | null;
    next: string | null;
  } | null;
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
  state?: PacCampaignState;
  frozen: boolean;
  editable: boolean;
  evaluatedOn: string;
  items: ChecklistItem[];
  counts: { applies: number; toVerify: number; notApplicable: number; open: number };
  blocking: PacBlocker[];
  events: ChecklistEvent[];
};

// --- Fase 5D-2A: verifications, controls, non-conformities, corrective actions ----------------------

export type PacCheckOutcome = 'NO_FINDINGS' | 'NON_CONFORMITY' | 'NOT_VERIFIABLE';
export type PacInspectionKind = 'ON_SITE' | 'DOCUMENTARY' | 'REMOTE' | 'OTHER';
export type PacInspectionOutcome = 'PENDING' | 'NO_FINDINGS' | 'FINDINGS';
export type PacNonconformityState = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';

export const PAC_CHECK_OUTCOME_LABELS: Record<PacCheckOutcome, string> = {
  NO_FINDINGS: 'Senza rilievi',
  NON_CONFORMITY: 'Non conformità',
  NOT_VERIFIABLE: 'Non verificabile',
};
export const PAC_INSPECTION_KIND_LABELS: Record<PacInspectionKind, string> = {
  ON_SITE: 'In azienda',
  DOCUMENTARY: 'Documentale',
  REMOTE: 'Da telerilevamento',
  OTHER: 'Altro',
};
export const PAC_INSPECTION_OUTCOME_LABELS: Record<PacInspectionOutcome, string> = {
  PENDING: 'In attesa del verbale',
  NO_FINDINGS: 'Senza rilievi',
  FINDINGS: 'Con rilievi',
};
export const PAC_NONCONFORMITY_STATE_LABELS: Record<PacNonconformityState, string> = {
  OPEN: 'Aperta',
  IN_PROGRESS: 'Azione in corso',
  RESOLVED: 'Risolta',
  CLOSED: 'Chiusa senza azione',
};

export type PacRecordDocument = {
  linkId: string;
  documentId: string;
  title: string | null;
  verification: 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
  archived: boolean;
};

export type PacVerification = {
  id: string;
  itemId: string;
  ruleCode: string;
  checkedOn: string;
  outcome: PacCheckOutcome;
  outcomeLabel: string;
  notes: string | null;
  by: string | null;
  byDelegation: boolean;
  createdAt: string;
  cancelled: { at: string; by: string | null; reason: string } | null;
  documents: PacRecordDocument[];
  nonconformityId: string | null;
};

export type PacInspection = {
  id: string;
  inspectedOn: string;
  body: string;
  kind: PacInspectionKind;
  kindLabel: string;
  outcome: PacInspectionOutcome;
  outcomeLabel: string;
  notes: string | null;
  items: Array<{ id: string; ruleCode: string; title: string }>;
  documents: PacRecordDocument[];
  createdBy: string | null;
};

export type PacAction = {
  id: string;
  description: string;
  responsible: { userId: string | null; label: string } | null;
  dueDate: string;
  status: 'TO_DO' | 'DONE';
  statusLabel: string;
  late: boolean;
  doneOn: string | null;
  doneBy: string | null;
  doneNote: string | null;
  documents: PacRecordDocument[];
};

export type PacNonconformity = {
  id: string;
  itemId: string | null;
  ruleCode: string | null;
  source: 'CHECK' | 'INSPECTION' | 'MANUAL';
  sourceLabel: string;
  checkId: string | null;
  inspectionId: string | null;
  description: string;
  state: PacNonconformityState;
  stateLabel: string;
  openedBy: string | null;
  openedAt: string;
  resolved: { by: string | null; at: string; note: string; selfVerified: boolean } | null;
  closedReason: string | null;
  actions: PacAction[];
};

export type PacControls = {
  campaignId: string;
  state: PacCampaignState;
  stateLabel: string;
  canCheck: boolean;
  checks: PacVerification[];
  inspections: PacInspection[];
  nonconformities: PacNonconformity[];
  people: Array<{ id: string; label: string }>;
};

// --- Fase 5D-2B: the dossier of a campaign ------------------------------------------------------

/** A dossier made of a campaign, recorded with its SHA-256. */
export type PacDossier = {
  id: string;
  fileName: string;
  sha256: string;
  rows: number;
  createdAt: string;
  /** Who made it; null through a delegation. */
  by: string | null;
};

/** Whether a file is one of the dossiers of the campaign. */
export type PacDossierCheck = {
  sha256: string;
  match: { fileName: string; createdAt: string } | null;
};

// --- Fase 5E-1: the delivery packages of a campaign -----------------------------------------------

export type PacPackageState = 'PREPARED' | 'APPROVED' | 'RECEIVED' | 'WITHDRAWN';

/** A package delivered to a delegate: the dossier and the files of its documents, in a ZIP. */
export type PacPackage = {
  id: string;
  state: PacPackageState;
  stateLabel: string;
  recipient: string;
  grantId: string;
  fileName: string;
  sha256: string;
  fileSize: number;
  files: number;
  reserved: number;
  createdAt: string;
  /** Who did what; null through a delegation. */
  preparedBy: string | null;
  byDelegation: boolean;
  approvedAt: string | null;
  approvedBy: string | null;
  receivedAt: string | null;
  receivedBy: string | null;
  withdrawnAt: string | null;
  withdrawReason: string | null;
};

// --- Fase 5E-2: requests on a campaign ------------------------------------------------------------

export type PacRequestState = 'OPEN' | 'ANSWERED' | 'CLOSED';

/** A request on a campaign, from the delegate (a CAA) or from a person of the company. */
export type PacRequest = {
  id: string;
  message: string;
  item: { id: string; ruleCode: string; title: string } | null;
  dueDate: string | null;
  state: PacRequestState;
  stateLabel: string;
  /** The delegate's name, or the person of the company (not shown to a delegate). */
  openedBy: string | null;
  byDelegation: boolean;
  openedByUs: boolean;
  canClose: boolean;
  createdAt: string;
  answeredAt: string | null;
  closedAt: string | null;
  closeNote: string | null;
  answers: Array<{
    id: string;
    /** title null: a document the person may not see. */
    document: { id: string; title: string | null } | null;
    note: string | null;
    answeredBy: string | null;
    createdAt: string;
  }>;
};

// --- Fase 5F-2A: anomaly cases of a campaign -----------------------------------------------------

export type PacAnomalyKind = 'AMS_SIGNAL' | 'CHECK' | 'OTHER';
export type PacAnomalySeverity = 'LOW' | 'MEDIUM' | 'HIGH';
export type PacAnomalyState = 'OPEN' | 'EVIDENCE_REQUESTED' | 'IN_REVIEW' | 'CLOSED';
export type PacEvidenceQuality = 'TO_ASSESS' | 'GOOD' | 'INSUFFICIENT';

export const PAC_ANOMALY_KIND_LABELS: Record<PacAnomalyKind, string> = {
  AMS_SIGNAL: 'Segnalazione AMS',
  CHECK: 'Controllo',
  OTHER: 'Altro',
};
export const PAC_ANOMALY_SEVERITY_LABELS: Record<PacAnomalySeverity, string> = {
  LOW: 'Bassa',
  MEDIUM: 'Media',
  HIGH: 'Alta',
};
export const PAC_EVIDENCE_QUALITY_LABELS: Record<PacEvidenceQuality, string> = {
  TO_ASSESS: 'Da valutare',
  GOOD: 'Adeguata',
  INSUFFICIENT: 'Non sufficiente',
};

/** A document given as evidence of a case. */
export type PacCaseEvidence = {
  id: string;
  /** title null: a document the person may not see. */
  document: { id: string; title: string | null; fileName: string | null };
  quality: PacEvidenceQuality;
  qualityLabel: string;
  qualityNote: string | null;
  assessedAt: string | null;
  fromAnswer: boolean;
  photo: DocumentPhoto | null;
  /** Only once confirmed as evidence, and only to who sees the document. */
  position: {
    lat: number;
    lon: number;
    accuracy: number | null;
    altitude: number | null;
    confirmedAt: string;
    confirmedBy: string | null;
    version: number;
  } | null;
  positionToConfirm: boolean;
  createdAt: string;
};

export type PacCaseEvent = {
  kind: string;
  from: string | null;
  to: string | null;
  note: string | null;
  by: string | null;
  byDelegation: boolean;
  at: string;
};

/** A case: a signal of the Area Monitoring System, a check, or another anomaly. */
export type PacCase = {
  id: string;
  kind: PacAnomalyKind;
  kindLabel: string;
  source: string;
  receivedOn: string;
  description: string;
  severity: PacAnomalySeverity;
  severityLabel: string;
  state: PacAnomalyState;
  stateLabel: string;
  plots: Array<{ id: string; name: string }>;
  parcels: Array<{ id: string; label: string }>;
  assignee: { id: string; label: string } | null;
  due: {
    date: string;
    source: string | null;
    document: { id: string; title: string | null } | null;
    certainty: 'CONFIRMED' | 'TO_VERIFY';
  } | null;
  overdue: boolean;
  outcome: string | null;
  outcomeDocument: { id: string; title: string | null } | null;
  closedAt: string | null;
  openedBy: string | null;
  byDelegation: boolean;
  evidence: PacCaseEvidence[];
  requests: Array<{ id: string; message: string; state: PacRequestState; createdAt: string }>;
  history: PacCaseEvent[];
  createdAt: string;
};

export type PacCases = {
  cases: PacCase[];
  people: Array<{ id: string; label: string }>;
  plots: Array<{ id: string; name: string }>;
  parcels: Array<{ id: string; label: string }>;
  can: { close: boolean };
};

const CASE_VALUE_LABELS: Record<string, string> = {
  ...PAC_ANOMALY_KIND_LABELS,
  ...PAC_ANOMALY_SEVERITY_LABELS,
  ...PAC_EVIDENCE_QUALITY_LABELS,
  OPEN: 'Aperta',
  EVIDENCE_REQUESTED: 'Prove richieste',
  IN_REVIEW: 'In revisione',
  CLOSED: 'Chiusa',
};

/** One line of the history of a case, in Italian. */
export function describeCaseEvent(e: PacCaseEvent): string {
  const value = (v: string | null) => (v ? (CASE_VALUE_LABELS[v] ?? v) : '');
  const why = e.note ? `: ${e.note}` : '';
  switch (e.kind) {
    case 'OPENED':
      return `Aperta (${value(e.to)})`;
    case 'DEADLINE':
      return e.to ? `Scadenza ${e.to.split('-').reverse().join('/')}${why}` : 'Scadenza tolta';
    case 'SEVERITY':
      return `Gravità da ${value(e.from).toLowerCase()} a ${value(e.to).toLowerCase()}`;
    case 'CHANGED':
      return 'Dati del caso cambiati';
    case 'STATE':
      return `Stato da «${value(e.from)}» a «${value(e.to)}»`;
    case 'REQUESTED':
      return `Prove richieste${why}`;
    case 'EVIDENCE_ADDED':
      return `Prova aggiunta${why}`;
    case 'EVIDENCE_REMOVED':
      return `Prova tolta${why}`;
    case 'ASSESSED':
      return `Prova valutata «${value(e.to)}»${why}`;
    case 'POSITION_CONFIRMED':
      return `Posizione della foto usata come prova${why}`;
    case 'POSITION_WITHDRAWN':
      return `Posizione della foto non più usata come prova${why}`;
    case 'CLOSED':
      return `Chiusa${why}`;
    case 'REOPENED':
      return `Riaperta${why}`;
    default:
      return e.kind;
  }
}

/** A delegation a package can be for. */
export type PacPackageRecipient = { grantId: string; name: string; validUntil: string };

const VALUE_LABELS: Record<string, string> = {
  ...PAC_OUTCOME_LABELS,
  ...PAC_CHECKLIST_STATUS_LABELS,
  ...PAC_CHECK_OUTCOME_LABELS,
  ...PAC_NONCONFORMITY_STATE_LABELS,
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
    case 'CHECKED':
      return `${rule}: verifica del ${italianDay(e.reason)}, «${value(e.toValue)}»`;
    case 'CHECK_CANCELLED':
      return `${rule}: annullata una verifica${why}`;
    case 'INSPECTION_ADDED':
      return `Registrato un controllo${why} (${PAC_INSPECTION_OUTCOME_LABELS[e.toValue as PacInspectionOutcome] ?? ''})`;
    case 'INSPECTION_CHANGED':
      return `Corretto un controllo${why}`;
    case 'NC_OPENED':
      return `${rule ? `${rule}: ` : ''}aperta una non conformità${why}`;
    case 'NC_RESOLVED':
      return `${rule ? `${rule}: ` : ''}non conformità risolta${why}`;
    case 'NC_CLOSED':
      return `${rule ? `${rule}: ` : ''}non conformità chiusa senza azione${why}`;
    case 'NC_REOPENED':
      return `${rule ? `${rule}: ` : ''}non conformità riaperta${why}`;
    case 'ACTION_ADDED':
      return `${rule ? `${rule}: ` : ''}azione correttiva entro il ${italianDay(e.toValue)}${why}`;
    case 'ACTION_CHANGED':
      return `${rule ? `${rule}: ` : ''}cambiata un’azione correttiva${why}`;
    case 'ACTION_DONE':
      return `${rule ? `${rule}: ` : ''}azione correttiva fatta il ${italianDay(e.toValue)}${why}`;
    case 'RECORD_DOCUMENT_LINKED':
      return `Collegato un documento a un ${e.toValue ?? 'elemento'}`;
    case 'RECORD_DOCUMENT_UNLINKED':
      return `Tolto un documento da un ${e.fromValue ?? 'elemento'}`;
    default:
      return `${rule} ${e.kind}`;
  }
}

/** «2027-05-15» as «15/05/2027» (the history keeps ISO days). */
function italianDay(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso ?? '');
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
