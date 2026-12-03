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
  | { code: 'PLOT_WITHOUT_TENURE'; plotId: string; plotName: string; parcels: string[] };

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
  }
}

/** «2020–2027», «dal 2023», «fino al 2027», or «tutte». */
export function yearsText(i: { fromYear: number | null; toYear: number | null }): string {
  if (i.fromYear && i.toYear) return `${i.fromYear}–${i.toYear}`;
  if (i.fromYear) return `dal ${i.fromYear}`;
  if (i.toYear) return `fino al ${i.toYear}`;
  return 'tutte le campagne';
}
