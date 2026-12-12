/**
 * Data, like the modules: the Core reaches it through registry.ts.
 *
 * Fase 1D: the catalog of the agricultural modules (AGR-01…AGR-15) of the owner's spec, with the
 * real state of each one. A module is a description, not something switched on: what is switched
 * on, per organization, are the functions of the sector (sector-features.ts), from the console.
 *
 * - `features`: the functions of the sector that already cover part of the module.
 * - `technical`: how far it is built. Nothing is «disponibile» until it has been tested with the
 *   pilot and approved by the owner (spec §10): a built function is at most «in collaudo».
 * - `compliance`: whether its rules were checked against official sources; today never.
 * - Suggestions come from the activities declared in the company profile (spec §4.1): they are
 *   reasons to look at a module, never an obligation, an activation or a charge.
 */

export const TECHNICAL_STATES = [
  'NOT_AVAILABLE',
  'DESIGNED',
  'IN_DEVELOPMENT',
  'IN_TESTING',
  'AVAILABLE',
] as const;
export type TechnicalState = (typeof TECHNICAL_STATES)[number];

export const COMPLIANCE_STATES = ['NOT_VERIFIED', 'IN_REVIEW', 'VALIDATED', 'TO_UPDATE'] as const;
export type ComplianceState = (typeof COMPLIANCE_STATES)[number];

export type CatalogModule = {
  code: string;
  title: string;
  /** One sentence for people: what the module is for. */
  description: string;
  /** Functions of the sector (sector-features.ts) that cover part of it today. */
  features: readonly string[];
  technical: TechnicalState;
  compliance: ComplianceState;
  /** What it will not do, from the spec. */
  limits: string;
};

export type AgriCatalog = {
  edition: string;
  modules: readonly CatalogModule[];
  /** Functions of the sector that belong to no AGR code. */
  extraFeatures: readonly string[];
};

export const AGRI_CATALOG: AgriCatalog = {
  edition: '2026-11 (stati da verificare con TerreFVG)',
  modules: [
    {
      code: 'AGR-01',
      title: 'Quaderno di campagna e fitosanitari',
      description:
        'Trattamenti e lavorazioni per appezzamento, con rettifiche senza perdere lo storico.',
      features: ['field_book'],
      technical: 'IN_TESTING',
      compliance: 'NOT_VERIFIED',
      limits:
        'Non inventa dosi né autorizzazioni; nessun invio ufficiale senza specifiche validate.',
    },
    {
      code: 'AGR-02',
      title: 'Fertilizzazioni, nitrati e irrigazioni',
      // Fase 4C: fertilizations and irrigations are written in the field book (AGR-01); a
      // function belongs to one module only, so here stay the calendars and the nitrates.
      description:
        'Concimazioni e irrigazioni si registrano nel Quaderno di campagna (AGR-01); qui calendari e avvisi su nitrati e acqua.',
      features: [],
      technical: 'DESIGNED',
      compliance: 'NOT_VERIFIED',
      limits: 'Nessun calcolo dichiarato conforme senza parametri regionali verificati.',
    },
    {
      code: 'AGR-03',
      title: 'Fascicolo PAC e rapporti con CAA',
      description:
        'Checklist per campagna, scadenze, anomalie e dossier da condividere con il CAA.',
      features: ['cap_file', 'pac_campaign'],
      technical: 'IN_TESTING',
      compliance: 'NOT_VERIFIED',
      limits: 'Fascicolo di supporto: non sostituisce il SIAN né presenta domande.',
    },
    {
      code: 'AGR-04',
      title: 'Vitivinicolo e registri di cantina',
      description: 'Vendemmie, trasformazioni, vasche, lotti, imbottigliamenti e giacenze.',
      features: ['winery'],
      technical: 'IN_TESTING',
      compliance: 'NOT_VERIFIED',
      limits:
        'Registro interno da riportare nel SIAN: SinfonIA non invia nulla e non sostituisce i registri telematici.',
    },
    {
      code: 'AGR-05',
      title: 'Zootecnia e registri di allevamento',
      description: 'Capi, movimentazioni, trattamenti, mangimi e documenti sanitari.',
      features: [],
      technical: 'DESIGNED',
      compliance: 'NOT_VERIFIED',
      limits: 'Non sostituisce i registri ufficiali (BDN) né le indicazioni veterinarie.',
    },
    {
      code: 'AGR-06',
      title: 'Birrifici, cotte e accise',
      description: 'Materie prime, cotte, mosto, birra condizionata, lotti e giacenze.',
      features: [],
      technical: 'DESIGNED',
      compliance: 'NOT_VERIFIED',
      limits: 'Nessun invio all’Agenzia delle Dogane; servono registri reali e consulenza accise.',
    },
    {
      code: 'AGR-07',
      title: 'HACCP e autocontrollo alimentare',
      description: 'Registri di temperature e pulizie, controlli, non conformità e richiami.',
      features: ['food_safety'],
      technical: 'IN_TESTING',
      compliance: 'NOT_VERIFIED',
      limits: 'Non genera piani HACCP «certificati»: le procedure le predispone un responsabile.',
    },
    {
      code: 'AGR-08',
      title: 'BIO, SQNPI e certificazioni',
      description: 'Organismo di controllo, visite ispettive, non conformità e rinnovi.',
      features: ['organic_certification'],
      technical: 'IN_TESTING',
      compliance: 'NOT_VERIFIED',
      limits: 'Nessun rilascio automatico di certificazioni.',
    },
    {
      code: 'AGR-09',
      title: 'Rifiuti agricoli e RENTRI',
      description: 'Tipologie di rifiuti, conferimenti, formulari e scadenze.',
      features: ['waste_records'],
      technical: 'IN_TESTING',
      compliance: 'NOT_VERIFIED',
      limits: 'Nessuna iscrizione automatica né classificazione normativa definitiva.',
    },
    {
      code: 'AGR-10',
      title: 'Sicurezza, lavoro e formazione',
      description: 'DVR, formazione, abilitazioni, attrezzature e relative scadenze.',
      features: ['risk_assessment', 'training_safety', 'trade_licenses'],
      technical: 'IN_TESTING',
      compliance: 'NOT_VERIFIED',
      limits: 'Non redige il DVR al posto di un professionista; dati sanitari protetti.',
    },
    {
      code: 'AGR-11',
      title: 'Bandi, contributi e rendicontazione',
      description: 'Bandi, requisiti, domande, spese e dossier di rendicontazione.',
      features: ['grants'],
      technical: 'IN_TESTING',
      compliance: 'NOT_VERIFIED',
      limits: 'Nessuna garanzia di ammissibilità; nessun invio di domande senza autorizzazione.',
    },
    {
      code: 'AGR-12',
      title: 'Lotti e tracciabilità IRIS Trust',
      description: 'Origine, trasformazioni e vendita dei lotti, con dossier per IRIS Trust.',
      features: [],
      technical: 'DESIGNED',
      compliance: 'NOT_VERIFIED',
      limits: 'Nessun bollino senza esito verificato dal provider.',
    },
    {
      code: 'AGR-13',
      title: 'Quota TerreFVG: acquisti anticipati',
      description: 'Campagne di prenotazione, ordini, consegne e rendiconti.',
      features: [],
      technical: 'DESIGNED',
      compliance: 'NOT_VERIFIED',
      limits: 'Nessun incasso in SinfonIA; servono accordi e un provider di pagamento autorizzato.',
    },
    {
      code: 'AGR-14',
      title: 'EUDR e due diligence di filiera',
      description: 'Screening di applicabilità, fornitori, provenienza ed evidenze.',
      features: [],
      technical: 'DESIGNED',
      compliance: 'NOT_VERIFIED',
      limits: 'Non certifica la conformità né invia dichiarazioni.',
    },
    {
      code: 'AGR-15',
      title: 'Energia, acqua e sostenibilità',
      description: 'Consumi, misurazioni e indicatori nel tempo.',
      features: [],
      technical: 'DESIGNED',
      compliance: 'NOT_VERIFIED',
      limits: 'Distingue dati misurati, stimati e dichiarati; nessuna certificazione ambientale.',
    },
  ],
  extraFeatures: ['farm_fuel'],
};

/** Modules suggested by each activity of the profile (spec §4.1). */
const SUGGESTED_BY: Readonly<Record<string, readonly string[]>> = {
  crops: ['AGR-01', 'AGR-02', 'AGR-03'],
  fruit_veg: ['AGR-01', 'AGR-02', 'AGR-03'],
  vineyard_winery: ['AGR-01', 'AGR-04', 'AGR-12'],
  livestock: ['AGR-05', 'AGR-10', 'AGR-12'],
  brewery: ['AGR-06', 'AGR-07', 'AGR-12'],
  food_processing: ['AGR-07', 'AGR-12'],
  organic: ['AGR-08'],
  quota_sales: ['AGR-13'],
};

/** Always «da valutare» for a company with a profile, whatever it declared (spec §4.1). */
export const ALWAYS_TO_EVALUATE: readonly string[] = ['AGR-09', 'AGR-11', 'AGR-14', 'AGR-15'];

export type ModuleSuggestion = {
  code: string;
  /** The activities of the profile that suggest it; empty for the ones always to evaluate. */
  becauseOf: string[];
};

/**
 * The modules suggested by the activities declared, in catalog order, each with the activities
 * that suggest it; then those always to evaluate. Nothing without activities.
 */
export function suggestModules(activities: readonly string[]): ModuleSuggestion[] {
  if (activities.length === 0) return [];
  const out: ModuleSuggestion[] = [];
  for (const m of AGRI_CATALOG.modules) {
    const becauseOf = activities.filter((a) => SUGGESTED_BY[a]?.includes(m.code));
    if (becauseOf.length > 0) out.push({ code: m.code, becauseOf });
    else if (ALWAYS_TO_EVALUATE.includes(m.code)) out.push({ code: m.code, becauseOf: [] });
  }
  return out;
}

/** The catalog of a sector module; only agriculture has one. */
export function catalogOf(moduleId: string): AgriCatalog | undefined {
  return moduleId === 'agri' ? AGRI_CATALOG : undefined;
}
