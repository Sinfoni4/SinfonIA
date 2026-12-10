import { ITALIAN_REGIONS } from '../../modules/italian-regions.js';

import type { FactDefinition } from '../pac/pac-rule-engine.js';

/**
 * Fase 7B-1 (AGR-09): the facts the rules on waste read. The same list for farms and for
 * artisans: only the answers change. The answers are declarations of the company (or of who works
 * for it); the outcome is a suggestion a person confirms, never a decision.
 *
 * `profile.*` and `waste.*` are asked once for the company; `site.*` come from the site; `types.*`
 * come from the waste types whose code a person confirmed.
 */

export const WASTE_COMPANY_FORMS = [
  { value: 'AGRI_ENTREPRENEUR', label: 'Imprenditore agricolo (art. 2135 c.c.)' },
  { value: 'AGRI_CONTRACTOR', label: 'Impresa agromeccanica o contoterzista' },
  { value: 'ARTISAN', label: 'Impresa artigiana' },
  { value: 'OTHER_COMPANY', label: 'Altra impresa' },
  { value: 'PROFESSIONAL', label: 'Professionista non in forma d’impresa' },
] as const;

export const WASTE_TRADES = [
  { value: 'FARMING', label: 'Coltivazione' },
  { value: 'LIVESTOCK', label: 'Allevamento' },
  { value: 'AGRITOURISM', label: 'Agriturismo e trasformazione' },
  { value: 'HAIRDRESSER', label: 'Acconciatore' },
  { value: 'BEAUTICIAN', label: 'Estetista' },
  { value: 'TATTOO', label: 'Tatuatore o piercer' },
  { value: 'MECHANIC', label: 'Autoriparatore o meccanico' },
  { value: 'BODYSHOP', label: 'Carrozziere' },
  { value: 'METALWORK', label: 'Lavorazione dei metalli' },
  { value: 'WOODWORK', label: 'Falegname' },
  { value: 'BUILDER', label: 'Edile' },
  { value: 'PAINTER', label: 'Imbianchino o verniciatore' },
  { value: 'INSTALLER', label: 'Impiantista (elettricista, idraulico)' },
  { value: 'FOOD', label: 'Alimentare (panificio, laboratorio)' },
  { value: 'OTHER', label: 'Altro' },
] as const;

export const WASTE_FACTS: readonly FactDefinition[] = [
  {
    id: 'company.region',
    label: 'Regione della sede',
    group: 'Azienda',
    type: 'choice',
    options: ITALIAN_REGIONS,
  },
  {
    id: 'profile.form',
    label: 'Forma dell’impresa',
    group: 'Azienda',
    type: 'choice',
    options: WASTE_COMPANY_FORMS,
  },
  {
    id: 'profile.trade',
    label: 'Mestiere',
    group: 'Azienda',
    type: 'choice',
    options: WASTE_TRADES,
  },
  { id: 'profile.employees', label: 'Dipendenti dell’impresa', group: 'Azienda', type: 'number' },
  {
    id: 'profile.turnover',
    label: 'Volume d’affari annuo',
    group: 'Azienda',
    type: 'number',
    unit: '€',
  },
  {
    id: 'waste.hazardous',
    label: 'Produce rifiuti pericolosi',
    group: 'Rifiuti',
    type: 'boolean',
  },
  {
    id: 'waste.processing',
    label: 'Produce rifiuti non pericolosi da lavorazioni industriali o artigianali',
    group: 'Rifiuti',
    type: 'boolean',
  },
  {
    id: 'waste.circuit',
    label: 'Aderisce a un circuito organizzato di raccolta',
    group: 'Rifiuti',
    type: 'boolean',
  },
  {
    id: 'waste.cooperative',
    label: 'Conferisce a una cooperativa o consorzio di cui è socio',
    group: 'Rifiuti',
    type: 'boolean',
  },
  {
    id: 'waste.ownTransport',
    label: 'Trasporta i propri rifiuti in conto proprio',
    group: 'Rifiuti',
    type: 'boolean',
  },
  { id: 'site.employees', label: 'Addetti della sede', group: 'Sede', type: 'number' },
  {
    id: 'types.hazardous',
    label: 'Tipologie pericolose confermate nella sede',
    group: 'Tipologie confermate',
    type: 'number',
  },
  {
    id: 'types.codes',
    label: 'Codici EER confermati nella sede',
    group: 'Tipologie confermate',
    type: 'list',
  },
];

/** The facts the company answers once (the others come from the sites and the types). */
export const WASTE_ANSWER_FACTS = WASTE_FACTS.filter(
  (f) => f.id.startsWith('profile.') || f.id.startsWith('waste.'),
);
