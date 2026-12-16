import {
  CAP_FILE_RECORDS,
  FARM_FUEL_RECORDS,
  FIELD_BOOK_RECORDS,
  LICENSE_RECORDS,
  ORGANIC_RECORDS,
  RISK_ASSESSMENT_RECORDS,
  TRAINING_RECORDS,
  type SectorRecordKind,
} from './sector-records.js';

import type { ModuleId } from '../core/modules/module.contract.js';

/**
 * Data, like the modules: the Core reaches it through registry.ts.
 *
 * The functions of a sector (agriculture, crafts, ...): each one belongs to one or more sector
 * modules and is switched on by the platform for an organization of that sector, from the console.
 *
 * Unlike the common functions (features.ts), which are on unless turned off, these start off:
 * they are stored as the list of the ones turned on (`tenant.enabled_features`), and only those of
 * the organization's own module count, so changing the sector hides the others.
 *
 * `ready: false` marks a function still being built: it can already be turned on, and the
 * dashboard and the Mini App show it as «in preparazione». A built function has a register
 * (`records`, sector-records.ts) and two permissions of its own, `<id>.read` and `<id>.manage`.
 */
export type SectorFeatureDefinition = {
  id: string;
  label: string;
  /** One sentence for people: what the function does. */
  description: string;
  modules: readonly ModuleId[];
  ready: boolean;
  /** The kinds of entry of its register; only for a built function. */
  records?: readonly SectorRecordKind[];
};

export const SECTOR_FEATURES = [
  {
    id: 'risk_assessment',
    label: 'Documento di valutazione dei rischi',
    description:
      'Il DVR dell’azienda con i suoi aggiornamenti, le figure della sicurezza e i documenti collegati.',
    modules: ['agri', 'artisan'],
    ready: true,
    records: RISK_ASSESSMENT_RECORDS,
  },
  {
    id: 'field_book',
    label: 'Quaderno di campagna',
    description:
      'Trattamenti, concimazioni, semine, lavorazioni, irrigazioni, raccolte e osservazioni per appezzamento, da compilare anche dal telefono.',
    modules: ['agri'],
    ready: true,
    records: FIELD_BOOK_RECORDS,
  },
  {
    id: 'cap_file',
    label: 'Fascicolo e scadenze PAC',
    description: 'Fascicolo aziendale, domanda unica PAC e le relative scadenze.',
    modules: ['agri'],
    ready: true,
    records: CAP_FILE_RECORDS,
  },
  {
    id: 'farm_fuel',
    label: 'Carburante agricolo',
    description: 'Assegnazione UMA del gasolio agevolato: richieste, consumi e fatture.',
    modules: ['agri'],
    ready: true,
    records: FARM_FUEL_RECORDS,
  },
  {
    id: 'organic_certification',
    label: 'Certificazioni BIO',
    description: 'Certificazioni biologiche e di qualità, con documenti e rinnovi.',
    modules: ['agri'],
    ready: true,
    records: ORGANIC_RECORDS,
  },
  {
    id: 'training_safety',
    label: 'Formazione e sicurezza',
    description:
      'Corsi obbligatori (sicurezza, primo soccorso, antincendio) e attestati in scadenza per ogni addetto.',
    modules: ['agri', 'artisan'],
    ready: true,
    records: TRAINING_RECORDS,
  },
  {
    id: 'trade_licenses',
    label: 'Abilitazioni e patentini',
    description:
      'Patentini e abilitazioni delle persone (fitosanitari, macchine, impianti, F-gas) con le scadenze di rinnovo.',
    modules: ['agri', 'artisan'],
    ready: true,
    records: LICENSE_RECORDS,
  },
  {
    // Fase 3A: a page of its own (parcels and plots), not a register.
    id: 'land',
    label: 'Terreni',
    description:
      'Particelle catastali e appezzamenti dell’azienda, con lo storico dei collegamenti e i controlli.',
    modules: ['agri'],
    ready: true,
  },
  {
    // Fase 5A: a page of its own (campaigns of the CAP), not a register.
    id: 'pac_campaign',
    label: 'Campagne PAC',
    description:
      'La campagna PAC di ogni anno: organismo pagatore, interventi, superfici dagli appezzamenti, stato e prova della consegna.',
    modules: ['agri'],
    ready: true,
  },
  {
    id: 'grants',
    label: 'Bandi e contributi',
    description:
      'Bandi con fonte ufficiale, requisiti, compatibilità indicativa (da verificare) e adesioni.',
    modules: ['artisan', 'agri'],
    ready: true,
  },
  {
    id: 'business_startup',
    label: 'Avvio e variazioni d’impresa',
    description: 'SCIA, iscrizione all’albo delle imprese artigiane e pratiche camerali.',
    modules: ['artisan'],
    ready: false,
  },
  {
    // Fase 7B-1 (AGR-09): one function for farms and artisans: screening of the sites with the
    // rules of the console, waste types, transporters and plants; register, FIR and deliveries
    // (7B-2); exports, summary for the MUD, dossier, delegation and Mini App (7B-3).
    id: 'waste_records',
    label: 'Rifiuti e RENTRI',
    description:
      'Verifica guidata degli obblighi (da confermare), tipologie con codice EER, trasportatori e impianti, registro di carico e scarico, FIR, riepilogo per il MUD e fascicolo.',
    modules: ['artisan', 'agri'],
    ready: true,
  },
  {
    // Fase 7C-1 (AGR-07): a page of its own, for farms that process food and for food crafts:
    // plants, the self-control plan as its responsible approved it, the control points.
    id: 'food_safety',
    label: 'HACCP e autocontrollo',
    description:
      'Stabilimenti, piano di autocontrollo approvato dal responsabile e punti di controllo con i loro limiti; poi registrazioni, non conformità e lotti.',
    modules: ['artisan', 'agri'],
    ready: true,
  },
  {
    // Fase 7D-1 (AGR-04): a page of its own, for farms with a cellar: the cellar, its vessels, the
    // products and the stock the register starts from; then operations, balances and registers.
    id: 'winery',
    label: 'Cantina e registri vitivinicoli',
    description:
      'Cantina, vasi vinari, prodotti e giacenza iniziale; poi operazioni di cantina, saldi e registri da riportare nel SIAN.',
    modules: ['agri'],
    ready: true,
  },
  {
    // Fase ART-A1-2b (ART-32): the refund of the excise on commercial diesel for the hauliers:
    // vehicles with their possession and eligibility, km of the quarter; then the invoices of the
    // fuel (ART-A2, ART-A3), the declaration (ART-A4) and its approval.
    id: 'excise_refund',
    label: 'Rimborso accise gasolio',
    description:
      'Mezzi con classe Euro, massa e periodi di possesso, km del trimestre; poi fatture del gasolio, calcolo per quadro e dichiarazione da approvare.',
    modules: ['artisan'],
    ready: true,
  },
] as const satisfies readonly SectorFeatureDefinition[];

export type SectorFeature = (typeof SECTOR_FEATURES)[number]['id'];

export const SECTOR_FEATURE_IDS = SECTOR_FEATURES.map((f) => f.id) as [
  SectorFeature,
  ...SectorFeature[],
];

const BY_ID = new Map<string, SectorFeatureDefinition>(SECTOR_FEATURES.map((f) => [f.id, f]));

export function isSectorFeature(value: string): value is SectorFeature {
  return BY_ID.has(value);
}

export function sectorFeature(id: string): SectorFeatureDefinition | undefined {
  return BY_ID.get(id);
}

/** Whether a function is a register (built, with kinds of entry), not a page of its own. */
export function hasRegister(id: string): boolean {
  const f = BY_ID.get(id);
  return Boolean(f?.ready && f.records?.length);
}

/** The kind of entry of a function's register, if both exist. */
export function sectorRecordKind(feature: string, kind: string): SectorRecordKind | undefined {
  return BY_ID.get(feature)?.records?.find((r) => r.kind === kind);
}

/** Whether a function of a sector exists for organizations of this module. */
export function sectorFeatureApplies(id: string, module: string): boolean {
  return (BY_ID.get(id)?.modules as readonly string[] | undefined)?.includes(module) ?? false;
}

/** The functions of the module's sector, in catalog order. */
export function sectorFeaturesOf(module: string): SectorFeatureDefinition[] {
  return SECTOR_FEATURES.filter((f) => (f.modules as readonly string[]).includes(module));
}

/** The functions of a sector that are on for an organization: turned on and of its module. */
export function activeSectorFeatures(
  module: string,
  enabled: readonly string[] | null | undefined,
): SectorFeatureDefinition[] {
  const on = new Set(enabled ?? []);
  return sectorFeaturesOf(module).filter((f) => on.has(f.id));
}

/** Where a function of a sector is shown: the dashboard, the Telegram Mini App, or both. */
export const SECTOR_CHANNELS = ['dashboard', 'miniapp'] as const;
export type SectorChannel = (typeof SECTOR_CHANNELS)[number];

export type ActiveSectorFeature = SectorFeatureDefinition & {
  dashboard: boolean;
  miniApp: boolean;
};

/**
 * The functions of a sector on for an organization in at least one place, each with where it is
 * shown: the dashboard (`enabled_features`) and the Mini App (`miniapp_features`) are chosen apart.
 */
export function sectorFeaturesOn(
  module: string,
  lists: {
    dashboard: readonly string[] | null | undefined;
    miniApp: readonly string[] | null | undefined;
  },
): ActiveSectorFeature[] {
  const dashboard = new Set(lists.dashboard ?? []);
  const miniApp = new Set(lists.miniApp ?? []);
  return sectorFeaturesOf(module)
    .map((f) => ({ ...f, dashboard: dashboard.has(f.id), miniApp: miniApp.has(f.id) }))
    .filter((f) => f.dashboard || f.miniApp);
}
