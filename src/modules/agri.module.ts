import { GENERIC_PRACTICE } from './generic.module.js';

import type { PracticeTypeDefinition, VerticalModule } from '../core/modules/module.contract.js';

const AGRI_SUB_STATES = [
  { key: 'collecting_documents', label: 'Raccolta documenti', during: ['CREATED'] },
  { key: 'under_review', label: 'In istruttoria', during: ['SUBMITTED'] },
  { key: 'integration_requested', label: 'Integrazione richiesta', during: ['SUBMITTED'] },
] as const satisfies PracticeTypeDefinition['subStates'];

/** Agricultural companies and their networks (pilot TerreFVG). */
export const AGRI_MODULE: VerticalModule = {
  id: 'agri',
  label: 'Agricoltura',
  description: 'Aziende agricole e reti: domande, certificazioni e adempimenti.',
  defaultKind: 'agri',
  practiceTypes: [
    GENERIC_PRACTICE,
    {
      kind: 'agri',
      label: 'Agricola',
      typeLabel: 'agricultural practice',
      summaryPrefix: 'pratica agricola',
      fields: [
        {
          key: 'procedure',
          label: 'Procedimento',
          type: 'choice',
          options: [
            { value: 'pac', label: 'Domanda PAC' },
            { value: 'csr', label: 'Bando di sviluppo rurale' },
            { value: 'organic', label: 'Certificazione biologica' },
            { value: 'other', label: 'Altro' },
          ],
        },
        { key: 'campaignYear', label: 'Anno della campagna', type: 'number', min: 2000, max: 2100 },
        { key: 'dueDate', label: 'Termine di presentazione', type: 'date' },
      ],
      subStates: AGRI_SUB_STATES,
      expectedDocuments: [
        { key: 'farm_file', label: 'Fascicolo aziendale aggiornato', required: true },
        { key: 'identity', label: "Documento d'identità del titolare", required: true },
        { key: 'chamber_record', label: 'Visura camerale', required: false },
        {
          key: 'organic_certificate',
          label: 'Certificato biologico',
          required: false,
          deadlineCategory: 'CERTIFICAZIONE_BIO',
        },
      ],
    },
    // Fase 2B: the first agricultural types, each with its own checklist. The documents are a
    // proposal to confirm with TerreFVG: data, so they change without a migration.
    {
      kind: 'agri_cap',
      label: 'Domanda PAC',
      typeLabel: 'CAP application',
      summaryPrefix: 'domanda PAC',
      fields: [
        { key: 'campaignYear', label: 'Anno della campagna', type: 'number', min: 2000, max: 2100 },
        { key: 'dueDate', label: 'Termine di presentazione', type: 'date' },
      ],
      subStates: AGRI_SUB_STATES,
      expectedDocuments: [
        { key: 'farm_file', label: 'Fascicolo aziendale aggiornato', required: true },
        { key: 'identity', label: "Documento d'identità del titolare", required: true },
        {
          key: 'land_titles',
          label: "Titoli di conduzione (proprietà o contratti d'affitto)",
          required: true,
        },
      ],
    },
    {
      kind: 'agri_grant',
      label: 'Bando e contributo',
      typeLabel: 'grant application',
      summaryPrefix: 'domanda di contributo',
      fields: [
        { key: 'call', label: 'Bando', type: 'text', maxLength: 200 },
        { key: 'dueDate', label: 'Scadenza del bando', type: 'date' },
      ],
      subStates: AGRI_SUB_STATES,
      expectedDocuments: [
        { key: 'call_text', label: 'Testo del bando', required: true },
        { key: 'quotes', label: 'Preventivi', required: true },
        { key: 'chamber_record', label: 'Visura camerale', required: true },
        { key: 'durc', label: 'DURC', required: true, deadlineCategory: 'DURC' },
      ],
    },
    {
      kind: 'agri_cert',
      label: 'Certificazione (BIO, SQNPI)',
      typeLabel: 'certification',
      summaryPrefix: 'certificazione',
      fields: [
        {
          key: 'scheme',
          label: 'Schema',
          type: 'choice',
          options: [
            { value: 'organic', label: 'Biologico' },
            { value: 'sqnpi', label: 'SQNPI' },
            { value: 'other', label: 'Altro' },
          ],
        },
        { key: 'dueDate', label: 'Termine', type: 'date' },
      ],
      subStates: AGRI_SUB_STATES,
      expectedDocuments: [
        { key: 'application', label: 'Domanda di certificazione', required: true },
        { key: 'control_plan', label: 'Piano di controllo', required: true },
        {
          key: 'previous_certificate',
          label: 'Certificato precedente',
          required: false,
          deadlineCategory: 'CERTIFICAZIONE_BIO',
        },
      ],
    },
  ],
  deadlineCategories: [
    'DURC',
    'SICUREZZA_LAVORO',
    'CERTIFICAZIONE_BIO',
    'VISITA_MEDICA',
    'PATENTINO',
    'ALTRO',
  ],
  aiInstructions:
    'Settore: aziende agricole e reti di imprese agricole. Le pratiche riguardano domande PAC, ' +
    'bandi di sviluppo rurale, certificazioni biologiche e adempimenti; il nome della pratica è ' +
    "di solito il procedimento o l'azienda.",
  welcome: '🌾 Benvenuto! Sei stato collegato alla tua organizzazione.',
};
