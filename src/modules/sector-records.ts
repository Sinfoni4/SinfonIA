import type { FieldDefinition } from '../core/modules/module.contract.js';
import type { ComplianceCategory, PlantProductKind } from '@prisma/client';

/**
 * Data, like the modules: what the register of each function of a sector holds.
 *
 * A function that is built has one or more kinds of entry (a treatment, a harvest, a licence…),
 * each with its fields. The fields reuse the practice fields (text, number, date, choice) and
 * are validated the same way: what is stored is only what is declared here.
 *
 * The content is a first version, to be checked with the pilot organizations (AGX-09).
 */
export type SectorRecordKind = {
  /** Stable identifier stored with the entry (`sector_record.kind`). */
  kind: string;
  /** Italian label for people. */
  label: string;
  fields: readonly FieldDefinition[];
  /** The fields that make the title of an entry, joined with « · » (choices by their label). */
  titleFields: readonly string[];
  /** A date field: when it happened, for the order of the register. */
  dateField?: string;
  /**
   * A date field that is an expiry: the entry gets a deadline of the organization in this
   * category, with the usual reminders, kept in step with the entry.
   */
  dueField?: string;
  deadlineCategory?: ComplianceCategory;
  /**
   * Amounts written with their unit in the PDF (e.g. «30 tonnellate»): value field → choice field
   * of the unit. CSV and Excel keep them in two columns, for calculations.
   */
  units?: Readonly<Record<string, string>>;
  /**
   * The label of an optional person of the organization to remind of the expiry (e.g. the holder
   * of a licence): the deadline is theirs too, so the reminders reach them in chat and they see it
   * among their deadlines. Stored as `notify` (a user id) beside the declared fields.
   */
  notify?: string;
  /**
   * Fase 3D: the entry may name a plot of the company (`plotId`, beside the declared fields): its
   * name is then written in the field `plot` as it is that day, and the crop is checked against
   * the crop plan.
   */
  plotLink?: boolean;
  /**
   * Fase 4A-1: the entry may name a product of the catalog (`productId`, beside the fields), of
   * these kinds: its name is written in the field `product` and its registration number kept as
   * they are that day.
   */
  productLink?: readonly PlantProductKind[];
  /**
   * Fase 4A-2: the entry may name an operator and a piece of equipment of the company
   * (`operatorId`, `equipmentId`, beside the fields): their names are written in the fields
   * `operator` and `equipment` as they are that day.
   */
  registryLink?: boolean;
  /**
   * Fase 4B: entries of this kind are reviewed (draft, incomplete, in review, approved,
   * corrected) and the register can be closed up to a day.
   */
  review?: boolean;
  /**
   * Fase 4C: a value that is not complete without another field (an amount of water without
   * «misurato» or «stimato», weather without its source): the entry stays «incompleta», with
   * this reason, until the other field is filled.
   */
  qualifiedBy?: Readonly<Record<string, { field: string; reason: string }>>;
  /**
   * Fase 4D: the register holds what has been done: the date of an entry (`dateField`) cannot be
   * after today (Rome), not even in a draft.
   */
  pastOnly?: boolean;
  /** Fase 4D: pairs of numbers where the first cannot be more than the second (min and max). */
  ordered?: readonly { low: string; high: string; message: string }[];
  /**
   * Fase 4D: at least one of these fields says what was done (an irrigation with neither volume
   * nor duration): without them the entry stays «incompleta», with this reason.
   */
  oneOf?: readonly { fields: readonly string[]; reason: string }[];
};

const NOTIFY = 'Persona da avvisare in SinfonIA';

const NOTES: FieldDefinition = { key: 'notes', label: 'Note', type: 'text', maxLength: 1000 };

const PLOT: FieldDefinition = {
  key: 'plot',
  label: 'Appezzamento',
  type: 'text',
  required: true,
  maxLength: 120,
};
const CROP: FieldDefinition = {
  key: 'crop',
  label: 'Coltura',
  type: 'text',
  required: true,
  maxLength: 120,
};
const AREA: FieldDefinition = {
  key: 'area',
  label: 'Superficie (ha)',
  type: 'number',
  min: 0,
  max: 100_000,
  decimals: 4,
};

const AMOUNT_UNITS = [
  { value: 'kg_ha', label: 'kg/ha' },
  { value: 'l_ha', label: 'l/ha' },
  { value: 'kg', label: 'kg' },
  { value: 'l', label: 'l' },
  { value: 'q', label: 'quintali' },
  { value: 't', label: 'tonnellate' },
] as const;

/** Fase 4C: the seed or the seedlings of a sowing or a transplant. */
const SOWING_UNITS = [
  { value: 'kg', label: 'kg' },
  { value: 'kg_ha', label: 'kg/ha' },
  { value: 'plants', label: 'piantine' },
  { value: 'plants_ha', label: 'piantine/ha' },
] as const;

/** The people and the machine of a field operation, chosen from the company's lists (4A-2). */
const OPERATOR: FieldDefinition = {
  key: 'operator',
  label: 'Operatore',
  type: 'text',
  maxLength: 120,
};
const EQUIPMENT: FieldDefinition = {
  key: 'equipment',
  label: 'Attrezzatura',
  type: 'text',
  maxLength: 120,
};

/** Fase 4C: weather written by hand, always with where it comes from (QD-08). */
const WEATHER_SOURCE = 'weatherSource';
const WEATHER_REASON = 'Dati meteo senza la fonte (osservati o stimati)';

/**
 * Quaderno di campagna: treatments, fertilizations and harvests per plot; with Fase 4C also
 * sowings, field operations, irrigations and observations (QD-04, QD-05, QD-06, QD-08).
 */
export const FIELD_BOOK_RECORDS: readonly SectorRecordKind[] = [
  {
    kind: 'treatment',
    label: 'Trattamento fitosanitario',
    plotLink: true,
    productLink: ['FITOSANITARIO', 'ALTRO'],
    registryLink: true,
    review: true,
    pastOnly: true,
    titleFields: ['product', 'crop'],
    dateField: 'date',
    units: { quantity: 'unit' },
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      PLOT,
      CROP,
      {
        key: 'product',
        label: 'Prodotto commerciale',
        type: 'text',
        required: true,
        maxLength: 160,
      },
      {
        key: 'quantity',
        label: 'Quantità',
        type: 'number',
        min: 0,
        max: 1_000_000,
        decimals: 3,
      },
      { key: 'unit', label: 'Unità', type: 'choice', options: AMOUNT_UNITS },
      AREA,
      { key: 'target', label: 'Avversità', type: 'text', maxLength: 160 },
      OPERATOR,
      // Fase 4A-2: the sprayer or machine used, from the equipment of the company.
      EQUIPMENT,
      NOTES,
    ],
  },
  {
    kind: 'fertilization',
    label: 'Concimazione',
    plotLink: true,
    productLink: ['CONCIME', 'ALTRO'],
    review: true,
    pastOnly: true,
    titleFields: ['product', 'crop'],
    dateField: 'date',
    units: { quantity: 'unit' },
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      PLOT,
      CROP,
      { key: 'product', label: 'Concime', type: 'text', required: true, maxLength: 160 },
      // Fase 4C (QD-04): what kind of material, and its title or composition as written on it.
      {
        key: 'fertilizerType',
        label: 'Tipologia',
        type: 'choice',
        options: [
          { value: 'mineral', label: 'Concime minerale' },
          { value: 'organic', label: 'Concime organico' },
          { value: 'organo_mineral', label: 'Concime organo-minerale' },
          { value: 'amendment', label: 'Ammendante' },
          { value: 'corrective', label: 'Correttivo' },
          { value: 'manure', label: 'Effluente zootecnico o digestato' },
          { value: 'other', label: 'Altro' },
        ],
      },
      {
        key: 'composition',
        label: 'Titolo o composizione',
        type: 'text',
        maxLength: 120,
      },
      {
        key: 'quantity',
        label: 'Quantità',
        type: 'number',
        min: 0,
        max: 1_000_000,
        decimals: 3,
      },
      { key: 'unit', label: 'Unità', type: 'choice', options: AMOUNT_UNITS },
      AREA,
      NOTES,
    ],
  },
  {
    kind: 'harvest',
    label: 'Raccolta',
    plotLink: true,
    review: true,
    pastOnly: true,
    titleFields: ['crop', 'plot'],
    dateField: 'date',
    units: { quantity: 'unit' },
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      PLOT,
      CROP,
      {
        key: 'quantity',
        label: 'Quantità',
        type: 'number',
        min: 0,
        max: 1_000_000,
        decimals: 3,
      },
      { key: 'unit', label: 'Unità', type: 'choice', options: AMOUNT_UNITS },
      // Fase 4C (QD-06): the lot of the harvested product, for traceability.
      { key: 'lot', label: 'Lotto del prodotto', type: 'text', maxLength: 60 },
      NOTES,
    ],
  },
  {
    kind: 'sowing',
    label: 'Semina o trapianto',
    plotLink: true,
    registryLink: true,
    review: true,
    pastOnly: true,
    titleFields: ['crop', 'plot'],
    dateField: 'date',
    units: { quantity: 'unit' },
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      PLOT,
      CROP,
      { key: 'variety', label: 'Varietà', type: 'text', maxLength: 120 },
      {
        key: 'method',
        label: 'Semina o trapianto',
        type: 'choice',
        options: [
          { value: 'sowing', label: 'Semina' },
          { value: 'transplant', label: 'Trapianto' },
        ],
      },
      {
        key: 'quantity',
        label: 'Quantità',
        type: 'number',
        min: 0,
        max: 1_000_000,
        decimals: 3,
      },
      { key: 'unit', label: 'Unità', type: 'choice', options: SOWING_UNITS },
      AREA,
      { key: 'seedLot', label: 'Lotto della semente', type: 'text', maxLength: 60 },
      OPERATOR,
      EQUIPMENT,
      NOTES,
    ],
  },
  {
    kind: 'tillage',
    label: 'Lavorazione',
    plotLink: true,
    registryLink: true,
    review: true,
    pastOnly: true,
    titleFields: ['operation', 'plot'],
    dateField: 'date',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      PLOT,
      // A field operation may come before the sowing: the crop is not required.
      { ...CROP, required: false },
      {
        key: 'operation',
        label: 'Tipo di lavorazione',
        type: 'choice',
        required: true,
        options: [
          { value: 'ploughing', label: 'Aratura' },
          { value: 'harrowing', label: 'Erpicatura' },
          { value: 'milling', label: 'Fresatura' },
          { value: 'rolling', label: 'Rullatura' },
          { value: 'mowing', label: 'Sfalcio' },
          { value: 'shredding', label: 'Trinciatura' },
          { value: 'pruning', label: 'Potatura' },
          { value: 'weeding', label: 'Diserbo meccanico' },
          { value: 'other', label: 'Altro' },
        ],
      },
      AREA,
      { key: 'hours', label: 'Ore di lavoro', type: 'number', min: 0, max: 1000, decimals: 2 },
      OPERATOR,
      EQUIPMENT,
      NOTES,
    ],
  },
  {
    kind: 'irrigation',
    label: 'Irrigazione',
    plotLink: true,
    review: true,
    pastOnly: true,
    titleFields: ['crop', 'plot'],
    dateField: 'date',
    qualifiedBy: {
      volume: {
        field: 'volumeSource',
        reason: 'Volume d’acqua senza «misurato» o «stimato»',
      },
    },
    oneOf: [{ fields: ['volume', 'hours'], reason: 'Irrigazione senza volume né durata' }],
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      PLOT,
      CROP,
      {
        key: 'method',
        label: 'Metodo',
        type: 'choice',
        options: [
          { value: 'drip', label: 'A goccia' },
          { value: 'sprinkler', label: 'Per aspersione' },
          { value: 'furrow', label: 'Per scorrimento' },
          { value: 'flood', label: 'Per sommersione' },
          { value: 'other', label: 'Altro' },
        ],
      },
      { key: 'hours', label: 'Durata (ore)', type: 'number', min: 0, max: 1000, decimals: 2 },
      { key: 'volume', label: 'Volume (m³)', type: 'number', min: 0, max: 10_000_000, decimals: 3 },
      {
        key: 'volumeSource',
        label: 'Volume misurato o stimato',
        type: 'choice',
        options: [
          { value: 'measured', label: 'Misurato' },
          { value: 'estimated', label: 'Stimato' },
        ],
      },
      {
        key: 'waterSource',
        label: 'Fonte dell’acqua',
        type: 'choice',
        options: [
          { value: 'well', label: 'Pozzo' },
          { value: 'consortium', label: 'Consorzio di bonifica' },
          { value: 'mains', label: 'Acquedotto' },
          { value: 'reservoir', label: 'Invaso' },
          { value: 'river', label: 'Corso d’acqua' },
          { value: 'other', label: 'Altro' },
        ],
      },
      { key: 'meter', label: 'Contatore', type: 'text', maxLength: 60 },
      AREA,
      NOTES,
    ],
  },
  {
    kind: 'observation',
    label: 'Osservazione in campo',
    plotLink: true,
    review: true,
    pastOnly: true,
    titleFields: ['observationType', 'plot'],
    dateField: 'date',
    qualifiedBy: {
      rain: { field: WEATHER_SOURCE, reason: WEATHER_REASON },
      tempMin: { field: WEATHER_SOURCE, reason: WEATHER_REASON },
      tempMax: { field: WEATHER_SOURCE, reason: WEATHER_REASON },
    },
    ordered: [
      {
        low: 'tempMin',
        high: 'tempMax',
        message: 'La temperatura minima è più alta della massima',
      },
    ],
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      PLOT,
      CROP,
      {
        key: 'observationType',
        label: 'Tipo di osservazione',
        type: 'choice',
        required: true,
        options: [
          { value: 'pest', label: 'Avversità' },
          { value: 'crop_state', label: 'Stato della coltura' },
          { value: 'weather_damage', label: 'Danno da meteo' },
          { value: 'other', label: 'Altro' },
        ],
      },
      { key: 'subject', label: 'Cosa si è osservato', type: 'text', maxLength: 300 },
      {
        key: 'severity',
        label: 'Intensità',
        type: 'choice',
        options: [
          { value: 'low', label: 'Bassa' },
          { value: 'medium', label: 'Media' },
          { value: 'high', label: 'Alta' },
        ],
      },
      { key: 'rain', label: 'Pioggia (mm)', type: 'number', min: 0, max: 2000, decimals: 1 },
      {
        key: 'tempMin',
        label: 'Temperatura minima (°C)',
        type: 'number',
        min: -60,
        max: 60,
        decimals: 1,
      },
      {
        key: 'tempMax',
        label: 'Temperatura massima (°C)',
        type: 'number',
        min: -60,
        max: 60,
        decimals: 1,
      },
      {
        key: WEATHER_SOURCE,
        label: 'Fonte del meteo',
        type: 'choice',
        options: [
          { value: 'observed', label: 'Osservato in azienda' },
          { value: 'estimated', label: 'Stimato da servizio meteo' },
        ],
      },
      NOTES,
    ],
  },
];

/** Abilitazioni e patentini: one entry per licence of a person, with its renewal. */
export const LICENSE_RECORDS: readonly SectorRecordKind[] = [
  {
    kind: 'license',
    label: 'Abilitazione o patentino',
    titleFields: ['licenseType', 'holder'],
    dateField: 'issuedOn',
    dueField: 'expiresOn',
    deadlineCategory: 'PATENTINO',
    notify: NOTIFY,
    fields: [
      { key: 'holder', label: 'Titolare', type: 'text', required: true, maxLength: 120 },
      {
        key: 'licenseType',
        label: 'Tipo',
        type: 'choice',
        required: true,
        options: [
          { value: 'plant_protection', label: 'Patentino prodotti fitosanitari' },
          { value: 'tractor', label: 'Abilitazione trattori' },
          { value: 'forklift', label: 'Carrelli elevatori' },
          { value: 'earthmoving', label: 'Macchine movimento terra' },
          { value: 'f_gas', label: 'Certificazione F-gas' },
          { value: 'electrical', label: 'Lavori elettrici (PES/PAV)' },
          { value: 'installer', label: 'Abilitazione impianti' },
          { value: 'other', label: 'Altra abilitazione' },
        ],
      },
      { key: 'number', label: 'Numero', type: 'text', maxLength: 60 },
      { key: 'issuer', label: 'Rilasciato da', type: 'text', maxLength: 160 },
      { key: 'issuedOn', label: 'Data di rilascio', type: 'date' },
      { key: 'expiresOn', label: 'Scadenza', type: 'date' },
      NOTES,
    ],
  },
];

/** A person named in an entry (the participant of a course, a safety role…). */
const PERSON = (label: string): FieldDefinition => ({
  key: 'person',
  label,
  type: 'text',
  required: true,
  maxLength: 120,
});

const YEAR: FieldDefinition = {
  key: 'year',
  label: 'Anno',
  type: 'number',
  required: true,
  min: 2000,
  max: 2100,
};

/** Risk assessment (DVR, D.Lgs. 81/2008): its revisions and the people of the safety system. */
export const RISK_ASSESSMENT_RECORDS: readonly SectorRecordKind[] = [
  {
    kind: 'revision',
    label: 'Redazione o revisione del DVR',
    titleFields: ['version', 'reason'],
    dateField: 'date',
    dueField: 'nextReview',
    deadlineCategory: 'SICUREZZA_LAVORO',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      {
        key: 'version',
        label: 'Versione o revisione',
        type: 'text',
        required: true,
        maxLength: 60,
      },
      {
        key: 'reason',
        label: 'Motivo',
        type: 'choice',
        options: [
          { value: 'first', label: 'Prima redazione' },
          { value: 'new_work', label: 'Nuove lavorazioni, macchine o sostanze' },
          { value: 'organization', label: 'Cambi organizzativi o di personale' },
          { value: 'accident', label: 'Infortunio o mancato infortunio' },
          { value: 'health', label: 'Esiti della sorveglianza sanitaria' },
          { value: 'periodic', label: 'Riesame periodico' },
        ],
      },
      { key: 'author', label: 'Redatto da', type: 'text', maxLength: 160 },
      { key: 'nextReview', label: 'Prossimo riesame', type: 'date' },
      NOTES,
    ],
  },
  {
    kind: 'safety_role',
    label: 'Figura della sicurezza',
    titleFields: ['role', 'person'],
    dateField: 'appointedOn',
    fields: [
      {
        key: 'role',
        label: 'Ruolo',
        type: 'choice',
        required: true,
        options: [
          { value: 'employer', label: 'Datore di lavoro' },
          { value: 'rspp', label: 'RSPP' },
          { value: 'rls', label: 'RLS' },
          { value: 'doctor', label: 'Medico competente' },
          { value: 'supervisor', label: 'Preposto' },
          { value: 'first_aid', label: 'Addetto al primo soccorso' },
          { value: 'fire', label: 'Addetto antincendio' },
        ],
      },
      PERSON('Persona'),
      { key: 'appointedOn', label: 'Nominato il', type: 'date', required: true },
      NOTES,
    ],
  },
];

/** Farm file and CAP applications (paying agency, through the CAA). */
export const CAP_FILE_RECORDS: readonly SectorRecordKind[] = [
  {
    kind: 'farm_file',
    label: 'Aggiornamento del fascicolo aziendale',
    titleFields: ['change', 'caa'],
    dateField: 'date',
    dueField: 'nextUpdate',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      { key: 'caa', label: 'CAA di riferimento', type: 'text', required: true, maxLength: 160 },
      { key: 'cuaa', label: 'CUAA', type: 'text', maxLength: 16 },
      {
        key: 'change',
        label: 'Variazione',
        type: 'choice',
        options: [
          { value: 'validation', label: 'Validazione annuale' },
          { value: 'land', label: 'Terreni e titoli di conduzione' },
          { value: 'crops', label: 'Piano colturale' },
          { value: 'livestock', label: 'Allevamenti' },
          { value: 'machinery', label: 'Macchine' },
          { value: 'company', label: 'Dati anagrafici o societari' },
        ],
      },
      { key: 'nextUpdate', label: 'Prossimo aggiornamento', type: 'date' },
      NOTES,
    ],
  },
  {
    kind: 'application',
    label: 'Domanda PAC',
    titleFields: ['applicationType', 'year'],
    dateField: 'date',
    dueField: 'deadline',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      YEAR,
      {
        key: 'applicationType',
        label: 'Domanda',
        type: 'choice',
        required: true,
        options: [
          { value: 'single', label: 'Domanda unica' },
          { value: 'amendment', label: 'Domanda di modifica' },
          { value: 'withdrawal', label: 'Ritiro parziale o totale' },
          { value: 'rural', label: 'Misura a superficie dello sviluppo rurale' },
        ],
      },
      {
        key: 'status',
        label: 'Stato',
        type: 'choice',
        options: [
          { value: 'to_submit', label: 'Da presentare' },
          { value: 'submitted', label: 'Presentata' },
          { value: 'review', label: 'In istruttoria' },
          { value: 'paid', label: 'Pagata' },
        ],
      },
      { key: 'protocol', label: 'Numero di protocollo', type: 'text', maxLength: 60 },
      { key: 'deadline', label: 'Termine di presentazione', type: 'date' },
      NOTES,
    ],
  },
  {
    kind: 'payment',
    label: 'Pagamento PAC ricevuto',
    titleFields: ['paymentType', 'year'],
    dateField: 'date',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      YEAR,
      {
        key: 'paymentType',
        label: 'Pagamento',
        type: 'choice',
        required: true,
        options: [
          { value: 'advance', label: 'Anticipo' },
          { value: 'balance', label: 'Saldo' },
          { value: 'eco', label: 'Ecoschemi' },
          { value: 'coupled', label: 'Sostegno accoppiato' },
          { value: 'rural', label: 'Sviluppo rurale' },
          { value: 'other', label: 'Altro' },
        ],
      },
      {
        key: 'amount',
        label: 'Importo (€)',
        type: 'number',
        min: 0,
        max: 100_000_000,
        decimals: 2,
      },
      NOTES,
    ],
  },
];

/** Subsidised farm fuel (UMA): yearly assignment and withdrawals. */
export const FARM_FUEL_RECORDS: readonly SectorRecordKind[] = [
  {
    kind: 'assignment',
    label: 'Assegnazione UMA',
    titleFields: ['year'],
    dateField: 'date',
    dueField: 'reportDue',
    fields: [
      { key: 'date', label: 'Data di assegnazione', type: 'date', required: true },
      YEAR,
      { key: 'booklet', label: 'Numero del libretto', type: 'text', maxLength: 60 },
      {
        key: 'diesel',
        label: 'Gasolio assegnato (l)',
        type: 'number',
        min: 0,
        max: 10_000_000,
        decimals: 2,
      },
      {
        key: 'petrol',
        label: 'Benzina assegnata (l)',
        type: 'number',
        min: 0,
        max: 10_000_000,
        decimals: 2,
      },
      {
        key: 'carryOver',
        label: 'Rimanenza dell’anno prima (l)',
        type: 'number',
        min: 0,
        max: 10_000_000,
        decimals: 2,
      },
      { key: 'reportDue', label: 'Termine per la dichiarazione dei consumi', type: 'date' },
      NOTES,
    ],
  },
  {
    kind: 'withdrawal',
    label: 'Prelievo di carburante',
    titleFields: ['fuel', 'supplier'],
    dateField: 'date',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      {
        key: 'fuel',
        label: 'Carburante',
        type: 'choice',
        required: true,
        options: [
          { value: 'diesel', label: 'Gasolio' },
          { value: 'petrol', label: 'Benzina' },
        ],
      },
      {
        key: 'liters',
        label: 'Litri',
        type: 'number',
        required: true,
        min: 0,
        max: 1_000_000,
        decimals: 2,
      },
      { key: 'supplier', label: 'Distributore', type: 'text', maxLength: 160 },
      { key: 'document', label: 'Fattura o DDT n.', type: 'text', maxLength: 60 },
      NOTES,
    ],
  },
];

/** Organic and quality certifications: certificates, inspections, yearly production plan. */
export const ORGANIC_RECORDS: readonly SectorRecordKind[] = [
  {
    kind: 'certificate',
    label: 'Certificato',
    titleFields: ['scheme', 'body'],
    dateField: 'issuedOn',
    dueField: 'expiresOn',
    deadlineCategory: 'CERTIFICAZIONE_BIO',
    fields: [
      {
        key: 'scheme',
        label: 'Schema',
        type: 'choice',
        required: true,
        options: [
          { value: 'organic', label: 'Biologico (Reg. UE 2018/848)' },
          { value: 'sqnpi', label: 'Produzione integrata (SQNPI)' },
          { value: 'globalgap', label: 'GlobalG.A.P.' },
          { value: 'pdo_pgi', label: 'DOP / IGP' },
          { value: 'other', label: 'Altro' },
        ],
      },
      {
        key: 'body',
        label: 'Organismo di controllo',
        type: 'text',
        required: true,
        maxLength: 160,
      },
      { key: 'number', label: 'Numero', type: 'text', maxLength: 60 },
      { key: 'products', label: 'Prodotti certificati', type: 'text', maxLength: 300 },
      { key: 'issuedOn', label: 'Data di rilascio', type: 'date', required: true },
      { key: 'expiresOn', label: 'Scadenza', type: 'date' },
      NOTES,
    ],
  },
  {
    kind: 'inspection',
    label: 'Visita ispettiva',
    titleFields: ['body', 'outcome'],
    dateField: 'date',
    dueField: 'correctiveDue',
    deadlineCategory: 'CERTIFICAZIONE_BIO',
    fields: [
      { key: 'date', label: 'Data', type: 'date', required: true },
      {
        key: 'body',
        label: 'Organismo di controllo',
        type: 'text',
        required: true,
        maxLength: 160,
      },
      {
        key: 'outcome',
        label: 'Esito',
        type: 'choice',
        options: [
          { value: 'compliant', label: 'Conforme' },
          { value: 'minor', label: 'Non conformità lievi' },
          { value: 'major', label: 'Non conformità gravi' },
          { value: 'pending', label: 'In attesa del verbale' },
        ],
      },
      { key: 'findings', label: 'Rilievi', type: 'text', maxLength: 1000 },
      { key: 'correctiveDue', label: 'Termine delle azioni correttive', type: 'date' },
      NOTES,
    ],
  },
  {
    kind: 'production_plan',
    label: 'Programma annuale di produzione (PAP)',
    titleFields: ['year'],
    dateField: 'date',
    dueField: 'nextDue',
    deadlineCategory: 'CERTIFICAZIONE_BIO',
    fields: [
      { key: 'date', label: 'Data di presentazione', type: 'date', required: true },
      YEAR,
      { key: 'nextDue', label: 'Termine del prossimo programma', type: 'date' },
      NOTES,
    ],
  },
];

/** Mandatory training, health checks and protective equipment, person by person. */
export const TRAINING_RECORDS: readonly SectorRecordKind[] = [
  {
    kind: 'course',
    label: 'Corso di formazione',
    titleFields: ['course', 'person'],
    dateField: 'completedOn',
    dueField: 'expiresOn',
    deadlineCategory: 'SICUREZZA_LAVORO',
    notify: NOTIFY,
    fields: [
      PERSON('Partecipante'),
      {
        key: 'course',
        label: 'Corso',
        type: 'choice',
        required: true,
        options: [
          { value: 'general', label: 'Formazione generale lavoratori' },
          { value: 'specific', label: 'Formazione specifica lavoratori' },
          { value: 'supervisor', label: 'Preposto' },
          { value: 'employer_rspp', label: 'Datore di lavoro RSPP' },
          { value: 'rls', label: 'RLS' },
          { value: 'first_aid', label: 'Primo soccorso' },
          { value: 'fire', label: 'Antincendio' },
          { value: 'refresher', label: 'Aggiornamento' },
          { value: 'other', label: 'Altro' },
        ],
      },
      { key: 'hours', label: 'Ore', type: 'number', min: 0, max: 1000, decimals: 1 },
      { key: 'provider', label: 'Ente di formazione', type: 'text', maxLength: 160 },
      { key: 'completedOn', label: 'Completato il', type: 'date', required: true },
      { key: 'expiresOn', label: 'Scadenza dell’aggiornamento', type: 'date' },
      NOTES,
    ],
  },
  {
    kind: 'medical_check',
    label: 'Visita medica',
    titleFields: ['person', 'outcome'],
    dateField: 'date',
    dueField: 'nextVisit',
    deadlineCategory: 'VISITA_MEDICA',
    notify: NOTIFY,
    fields: [
      PERSON('Lavoratore'),
      { key: 'date', label: 'Data', type: 'date', required: true },
      {
        key: 'outcome',
        label: 'Giudizio',
        type: 'choice',
        options: [
          { value: 'fit', label: 'Idoneo' },
          { value: 'fit_limits', label: 'Idoneo con prescrizioni o limitazioni' },
          { value: 'unfit_temporary', label: 'Non idoneo temporaneamente' },
          { value: 'unfit', label: 'Non idoneo' },
        ],
      },
      { key: 'nextVisit', label: 'Prossima visita', type: 'date' },
      NOTES,
    ],
  },
  {
    kind: 'ppe',
    label: 'Consegna di DPI',
    titleFields: ['items', 'person'],
    dateField: 'date',
    fields: [
      PERSON('Lavoratore'),
      { key: 'date', label: 'Data', type: 'date', required: true },
      {
        key: 'items',
        label: 'Dispositivi consegnati',
        type: 'text',
        required: true,
        maxLength: 300,
      },
      NOTES,
    ],
  },
];
