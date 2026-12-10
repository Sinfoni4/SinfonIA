/**
 * Fase 7B-1 (AGR-09): the waste a farm or an artisan usually produces, to start the list of the
 * company faster. The EER code here is only a proposal: the right code depends on how the waste
 * was produced and on what it contains, so a person confirms it (with an analysis or the safety
 * data sheet when needed) before it counts. A code with «*» is hazardous in the EER list.
 */

export type WasteCatalogEntry = {
  id: string;
  label: string;
  eer: string;
  physicalState: 'POWDER' | 'SOLID' | 'SLUDGE' | 'LIQUID';
  /** The modules it is suggested for. */
  modules: ReadonlyArray<'agri' | 'artisan'>;
  /** Why the code may be another one. */
  note?: string;
};

export const WASTE_CATALOG: readonly WasteCatalogEntry[] = [
  {
    id: 'plant_protection_containers',
    label: 'Contenitori di prodotti fitosanitari non bonificati',
    eer: '15 01 10*',
    physicalState: 'SOLID',
    modules: ['agri'],
    note: 'Bonificati con triplo risciacquo possono avere un codice non pericoloso (15 01 02).',
  },
  {
    id: 'expired_plant_protection',
    label: 'Prodotti fitosanitari scaduti o revocati',
    eer: '02 01 08*',
    physicalState: 'SOLID',
    modules: ['agri'],
  },
  {
    id: 'agricultural_plastics',
    label: 'Teli e film plastici agricoli (pacciamatura, serre, insilati)',
    eer: '02 01 04',
    physicalState: 'SOLID',
    modules: ['agri'],
  },
  {
    id: 'veterinary_medicines',
    label: 'Farmaci veterinari scaduti o inutilizzati',
    eer: '18 02 08',
    physicalState: 'SOLID',
    modules: ['agri'],
    note: 'Citotossici e citostatici hanno il codice 18 02 07*.',
  },
  {
    id: 'veterinary_sharps',
    label: 'Aghi, siringhe e materiali veterinari a rischio infettivo',
    eer: '18 02 02*',
    physicalState: 'SOLID',
    modules: ['agri'],
  },
  {
    id: 'waste_oil',
    label: 'Oli esausti da motori, ingranaggi e lubrificazione',
    eer: '13 02 05*',
    physicalState: 'LIQUID',
    modules: ['agri', 'artisan'],
  },
  {
    id: 'oil_filters',
    label: 'Filtri dell’olio',
    eer: '16 01 07*',
    physicalState: 'SOLID',
    modules: ['agri', 'artisan'],
  },
  {
    id: 'lead_batteries',
    label: 'Batterie al piombo',
    eer: '16 06 01*',
    physicalState: 'SOLID',
    modules: ['agri', 'artisan'],
  },
  {
    id: 'tyres',
    label: 'Pneumatici fuori uso',
    eer: '16 01 03',
    physicalState: 'SOLID',
    modules: ['agri', 'artisan'],
  },
  {
    id: 'contaminated_rags',
    label: 'Stracci, assorbenti e indumenti contaminati da oli o sostanze pericolose',
    eer: '15 02 02*',
    physicalState: 'SOLID',
    modules: ['agri', 'artisan'],
  },
  {
    id: 'plastic_packaging',
    label: 'Imballaggi in plastica',
    eer: '15 01 02',
    physicalState: 'SOLID',
    modules: ['agri', 'artisan'],
  },
  {
    id: 'paper_packaging',
    label: 'Imballaggi in carta e cartone',
    eer: '15 01 01',
    physicalState: 'SOLID',
    modules: ['agri', 'artisan'],
  },
  {
    id: 'scrap_metal',
    label: 'Ferro e acciaio',
    eer: '17 04 05',
    physicalState: 'SOLID',
    modules: ['agri', 'artisan'],
    note: 'Da lavorazioni meccaniche il codice è della famiglia 12 01 (es. 12 01 01).',
  },
  {
    id: 'paints_solvents',
    label: 'Pitture e vernici di scarto con solventi organici',
    eer: '08 01 11*',
    physicalState: 'LIQUID',
    modules: ['artisan'],
  },
  {
    id: 'solvents',
    label: 'Solventi esausti',
    eer: '14 06 03*',
    physicalState: 'LIQUID',
    modules: ['artisan'],
  },
  {
    id: 'cutting_emulsions',
    label: 'Emulsioni e oli da taglio',
    eer: '12 01 09*',
    physicalState: 'LIQUID',
    modules: ['artisan'],
  },
  {
    id: 'metal_shavings',
    label: 'Limatura e trucioli di metalli ferrosi',
    eer: '12 01 01',
    physicalState: 'SOLID',
    modules: ['artisan'],
  },
  {
    id: 'sawdust',
    label: 'Segatura, trucioli e ritagli di legno non trattato',
    eer: '03 01 05',
    physicalState: 'SOLID',
    modules: ['artisan'],
  },
  {
    id: 'construction_mixed',
    label: 'Rifiuti misti da costruzione e demolizione',
    eer: '17 09 04',
    physicalState: 'SOLID',
    modules: ['artisan'],
  },
  {
    id: 'electrical_equipment',
    label: 'Apparecchiature elettriche ed elettroniche fuori uso',
    eer: '16 02 14',
    physicalState: 'SOLID',
    modules: ['artisan'],
    note: 'Se contengono componenti pericolosi il codice è 16 02 13*.',
  },
  {
    id: 'sharps',
    label: 'Aghi e taglienti a rischio infettivo (estetica, tatuaggi)',
    eer: '18 01 03*',
    physicalState: 'SOLID',
    modules: ['artisan'],
  },
];

/** An EER code written as «NN NN NN» with an optional «*»: null when it is not one. */
export function normalizeEer(input: string): string | null {
  const digits = input.replace(/[^0-9*]/g, '');
  const m = /^(\d{2})(\d{2})(\d{2})(\*?)$/.exec(digits);
  return m ? `${m[1]} ${m[2]} ${m[3]}${m[4]}` : null;
}

/** Whether the EER list marks the code as hazardous (the «*»). */
export function eerHazardous(code: string): boolean {
  return code.trim().endsWith('*');
}

/** The typical waste for a module. */
export function wasteCatalogFor(module: string): WasteCatalogEntry[] {
  return WASTE_CATALOG.filter((e) => (e.modules as readonly string[]).includes(module));
}
