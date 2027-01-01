import {
  sectorRecordKind,
  type SectorFeature,
  type SectorRecordKind,
} from '../../modules/registry.js';
import { listCallsForCompany } from '../calls/call-company.service.js';
import { getApplication, listApplications } from '../calls/grant-application.service.js';
import { getExpenses } from '../calls/grant-expense.service.js';
import { todayInRome } from '../compliance/compliance.dates.js';
import { TENURE_KIND_LABELS } from '../compliance/linked-deadlines.js';
import { listInvoices } from '../excise/excise-invoices.service.js';
import { quarterOf } from '../excise/excise-rates.js';
import { getRefund } from '../excise/excise-refund.service.js';
import { getExciseOverview, requireExcise } from '../excise/excise-vehicles.service.js';
import { listLots } from '../food-safety/food-lots.service.js';
import { listNonConformities, listReadings } from '../food-safety/food-readings.service.js';
import { listRecalls } from '../food-safety/food-recalls.service.js';
import {
  LOT_STATE_LABELS,
  LOT_UNIT_LABELS,
  NC_STATE_LABELS,
  POINT_FREQUENCY_LABELS,
  POINT_KIND_LABELS,
  PRODUCT_DECISION_LABELS,
  RECALL_KIND_LABELS,
  RECALL_STATE_LABELS,
} from '../food-safety/food-safety.catalog.js';
import { getFoodSafetyOverview } from '../food-safety/food-safety.service.js';
import { getCropPlan } from '../land/crop-plan.js';
import { areaSummary } from '../land/field-book-link.js';
import { landAnomalies, listParcels, listPlots } from '../land/land.service.js';
import { getCompanyProfile } from '../organization/company-profile.service.js';
import { listCases } from '../pac/pac-anomaly.service.js';
import { getCampaign, listCampaigns } from '../pac/pac-campaign.service.js';
import { getChecklist } from '../pac/pac-checklist.service.js';
import { getControls } from '../pac/pac-controls.service.js';
import { requirePac } from '../pac/pac-interventions.js';
import { listRequests } from '../pac/pac-request.service.js';
import { SectorRecordService } from '../sector/sector-records.service.js';
import { getWasteSummary } from '../waste/waste-export.service.js';
import {
  getWasteStock,
  listWasteDeliveries,
  listWasteForms,
  listWasteRegister,
} from '../waste/waste-register.service.js';
import { getWasteOverview, listWastePartners, listWasteTypes } from '../waste/waste.service.js';
import { openWineDeadlines } from '../winery/winery-deadlines.js';
import { getWineryLedger } from '../winery/winery-operations.service.js';
import { OPERATION_KIND_LABELS, VESSEL_KIND_LABELS } from '../winery/winery.catalog.js';
import { getWineryOverview } from '../winery/winery.service.js';

import type { OpenAccess } from './platform-access.service.js';
import type { Principal } from '../authz/authorization.service.js';
import type { LandAnomaly } from '../land/land.service.js';
import type { FieldDefinition } from '../modules/module.contract.js';
import type { PrismaClient } from '@prisma/client';

/**
 * A3-4b: what the platform reads of the modules of a company while it is let in. Every part
 * becomes titles, columns and words chosen here one by one: what is added later to a module does
 * not show by itself. Never files nor ways to open them, notes, who did what in the company, or
 * the identifiers of its people. Nothing here writes: what a page of the company brings in step
 * when opened (the checklist of a CAP campaign) is read as it is.
 */

export type Section = {
  title: string;
  facts?: Array<{ label: string; value: string }>;
  columns?: string[];
  /** `id`: the row opens on its own page. */
  rows?: Array<{ id?: string; cells: string[] }>;
};
export type Choice = {
  key: 'quarter' | 'year';
  label: string;
  value: string;
  options: string[];
};
export type PartReading = {
  title?: string;
  choice?: Choice;
  sections: Section[];
  page?: number;
  totalPages?: number;
};
export type PartQuery = { page: number; quarter?: string; year?: number };
export type Reader = {
  list: (prisma: PrismaClient, access: OpenAccess, query: PartQuery) => Promise<PartReading>;
  one?: (prisma: PrismaClient, access: OpenAccess, id: string) => Promise<PartReading>;
};

// --- words ----------------------------------------------------------------------------------------

type Value = string | number | boolean | Date | null | undefined;

/** `2027-01-31` or a moment, as a day in Italy. */
function day(value: string | Date | null | undefined): string {
  if (!value) return '';
  const iso =
    typeof value === 'string' && value.length === 10 ? value : todayInRome(new Date(value));
  return iso.split('-').reverse().join('/');
}
const hectares = (squareMetres: number | null) =>
  squareMetres === null
    ? ''
    : `${(squareMetres / 10_000).toLocaleString('it-IT', { maximumFractionDigits: 4 })} ha`;
const euro = (amount: string | null) => (amount === null ? '' : `${amount} €`);

function text(value: Value): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'sì' : 'no';
  return value instanceof Date ? day(value) : String(value);
}

const facts = (title: string, values: Array<[string, Value]>): Section => ({
  title,
  facts: values
    .map(([label, value]) => ({ label, value: text(value) }))
    .filter((f) => f.value !== ''),
});

/** A table: a name and a value for each column, so that no column shows without being named. */
function table<T>(
  title: string,
  items: readonly T[],
  columns: Array<[string, (item: T) => Value]>,
  idOf?: (item: T) => string,
): Section {
  return {
    title,
    columns: columns.map(([name]) => name),
    rows: items.map((item) => ({
      ...(idOf ? { id: idOf(item) } : {}),
      cells: columns.map(([, value]) => text(value(item))),
    })),
  };
}

const fieldText = (field: FieldDefinition, value: unknown): string => {
  if (typeof value === 'number') return text(value);
  if (typeof value !== 'string') return '';
  if (field.type === 'date') return day(value);
  return field.options?.find((o) => o.value === value)?.label ?? value;
};
const fieldFacts = (
  fields: readonly FieldDefinition[],
  data: Record<string, unknown>,
): Array<[string, Value]> => fields.map((f) => [f.label, fieldText(f, data[f.key])]);

const thisYear = () => Number(todayInRome().slice(0, 4));
const warningsOf = (warnings: readonly string[]) => warnings.join('; ');

/** No title of the archive, and the name of a practice only when the practices are open too. */
const reachOf = (access: OpenAccess) => ({
  documents: 'none' as const,
  practices: access.parts.includes('practices'),
});
const actorOf = (access: OpenAccess) => ({
  orgId: access.orgId,
  userId: access.userId,
  // As for a delegate: the modules then leave out the people of the company.
  actorOrgId: access.orgId,
  documents: reachOf(access).documents,
  canManage: false,
});

// --- the parts ------------------------------------------------------------------------------------

const profile: Reader = {
  list: async (prisma, { orgId }) => {
    const view = await getCompanyProfile(prisma, orgId);
    const { definition, current } = view;
    return {
      sections: [
        facts('Stato', [
          ['Compilato', current ? `versione ${current.version}, ${day(current.createdAt)}` : 'no'],
          ['Completo', view.complete],
          ['Risposte mancanti', view.missing.join(', ')],
        ]),
        ...(current
          ? [
              facts('Dati comuni', fieldFacts(definition.common, current.data.common)),
              ...definition.activities
                .filter((a) => current.activities.includes(a.id))
                .map((a) =>
                  facts(a.label, [
                    ['Attività', 'sì'],
                    ...fieldFacts(a.fields, current.data.activities[a.id] ?? {}),
                  ]),
                ),
            ]
          : []),
      ],
    };
  },
};

const ANOMALIES: Record<LandAnomaly['kind'], string> = {
  DUPLICATE_PARCEL: 'particella ripetuta',
  PARCEL_OVERUSED: 'usata oltre la superficie catastale',
  PLOT_WITHOUT_PARCELS: 'appezzamento senza particelle',
  PARCEL_WITHOUT_PLOT: 'particella senza appezzamento',
  PARCEL_WITHOUT_TENURE: 'particella senza titolo di conduzione',
  TENURE_EXPIRED: 'titolo di conduzione scaduto',
  TENURE_OVER_SHARE: 'quote dei titoli oltre l’intero',
};

const land: Reader = {
  list: async (prisma, { orgId }, query) => {
    const year = query.year ?? thisYear();
    const [parcels, plots, anomalies, plan, areas] = await Promise.all([
      listParcels(prisma, orgId),
      listPlots(prisma, orgId),
      landAnomalies(prisma, orgId),
      getCropPlan(prisma, orgId, year),
      areaSummary(prisma, orgId, year),
    ]);
    return {
      choice: yearChoice('Campagna', year),
      sections: [
        facts('Superfici', [
          ['In conduzione', hectares(areas.totals.held)],
          ['Negli appezzamenti', hectares(areas.totals.plots)],
          [`Nel piano colturale ${year}`, hectares(areas.totals.planned)],
        ]),
        table('Particelle', parcels, [
          ['Particella', (p) => p.label],
          ['Superficie catastale', (p) => hectares(p.cadastralArea)],
          ['Usata', (p) => hectares(p.usedArea)],
          ['Titoli', (p) => p.tenures.map((t) => TENURE_KIND_LABELS[t.kind]).join(', ')],
        ]),
        table('Appezzamenti', plots, [
          ['Nome', (p) => p.name],
          ['Superficie', (p) => hectares(p.area)],
          ['Particelle', (p) => p.links.map((l) => l.parcelLabel).join(', ')],
        ]),
        table(`Piano colturale ${year}`, plan.draft, [
          ['Appezzamento', (l) => l.plotName],
          ['Coltura', (l) => l.crop],
          ['Varietà', (l) => l.variety],
          ['Superficie', (l) => hectares(l.area)],
          ['Inizio', (l) => day(l.startDate)],
          ['Raccolta', (l) => day(l.harvestDate)],
        ]),
        table('Versioni approvate', plan.versions, [
          ['Versione', (v) => v.version],
          ['Approvata il', (v) => day(v.approvedAt)],
          ['Righe', (v) => v.lines],
        ]),
        table('Da controllare', anomalies, [
          ['Dove', (a) => a.label],
          ['Che cosa', (a) => ANOMALIES[a.kind]],
        ]),
      ],
    };
  },
};

const pac: Reader = {
  list: async (prisma, { orgId }) => {
    await requirePac(prisma, orgId);
    return {
      sections: [
        table(
          'Campagne',
          await listCampaigns(prisma, orgId),
          [
            ['Anno', (c) => c.year],
            ['Stato', (c) => c.stateLabel],
            ['Organismo pagatore', (c) => c.payingAgency],
            ['Interventi', (c) => c.interventions],
            ['Superficie', (c) => hectares(c.area)],
            ['Consegnata il', (c) => day(c.deliveredAt)],
          ],
          (c) => c.id,
        ),
      ],
    };
  },
  one: async (prisma, access, id) => {
    const { orgId, userId } = access;
    await requirePac(prisma, orgId);
    const reach = reachOf(access);
    const viewer = { userId, orgId, reach, people: false };
    const campaign = await getCampaign(prisma, orgId, id, reach);
    const [checklist, controls, requests, anomalies] = await Promise.all([
      // As it is now: the page of the company brings it in step, here nothing is written.
      getChecklist(prisma, orgId, id, reach),
      getControls(prisma, orgId, id, reach, { people: false }),
      listRequests(prisma, orgId, id, viewer),
      listCases(prisma, orgId, id, viewer),
    ]);
    return {
      title: `Campagna PAC ${campaign.year}`,
      sections: [
        facts('Campagna', [
          ['Stato', campaign.stateLabel],
          ['Organismo pagatore', campaign.payingAgency],
          ['Superficie richiesta', hectares(campaign.area)],
          ['Consegnata il', day(campaign.deliveredAt)],
          ['Checklist valutata il', day(checklist.evaluatedOn)],
          ['Voci da fare', checklist.counts.open],
        ]),
        table('Interventi', campaign.lines, [
          ['Codice', (l) => l.code],
          ['Intervento', (l) => l.name],
          ['Stato', (l) => l.statusLabel],
          ['Superficie', (l) => hectares(l.area)],
          ['Appezzamenti', (l) => l.surfaces.map((s) => s.plotName).join(', ')],
        ]),
        table(
          'Checklist',
          checklist.items.filter((i) => !i.removed),
          [
            ['Regola', (i) => i.ruleCode],
            ['Voce', (i) => i.title],
            ['Esito', (i) => i.effectiveLabel],
            ['Stato', (i) => i.statusLabel],
            ['Scadenza', (i) => day(i.deadline?.date)],
            [
              'Prove mancanti',
              (i) =>
                i.evidence
                  .filter((e) => e.state === 'MISSING')
                  .map((e) => e.label)
                  .join(', '),
            ],
          ],
        ),
        table('Verifiche', controls.checks, [
          ['Data', (c) => day(c.checkedOn)],
          ['Regola', (c) => c.ruleCode],
          ['Esito', (c) => c.outcomeLabel],
          ['Annullata', (c) => c.cancelled !== null],
        ]),
        table('Ispezioni', controls.inspections, [
          ['Data', (c) => day(c.inspectedOn)],
          ['Ente', (c) => c.body],
          ['Tipo', (c) => c.kindLabel],
          ['Esito', (c) => c.outcomeLabel],
        ]),
        table('Non conformità', controls.nonconformities, [
          ['Aperta il', (n) => day(n.openedAt)],
          ['Descrizione', (n) => n.description],
          ['Stato', (n) => n.stateLabel],
          ['Azioni aperte', (n) => n.actions.filter((a) => a.doneOn === null).length],
        ]),
        table('Richieste', requests, [
          ['Del', (r) => day(r.createdAt)],
          ['Richiesta', (r) => r.message],
          ['Stato', (r) => r.stateLabel],
          ['Entro', (r) => day(r.dueDate)],
        ]),
        table('Anomalie', anomalies.cases, [
          ['Ricevuta il', (c) => day(c.receivedOn)],
          ['Tipo', (c) => c.kindLabel],
          ['Descrizione', (c) => c.description],
          ['Gravità', (c) => c.severityLabel],
          ['Stato', (c) => c.stateLabel],
          ['Entro', (c) => day(c.due?.date)],
        ]),
      ],
    };
  },
};

const calls: Reader = {
  list: async (prisma, { orgId }) => {
    const [open, applications] = await Promise.all([
      listCallsForCompany(prisma, orgId),
      listApplications(prisma, orgId),
    ]);
    return {
      sections: [
        table(
          'Domande',
          applications,
          [
            ['Bando', (a) => a.title],
            ['Stato', (a) => a.stateLabel],
            ['Presentata il', (a) => day(a.submittedOn)],
            ['Protocollo', (a) => a.protocolNumber],
            ['Rendicontazione entro', (a) => day(a.reportingDueOn)],
          ],
          (a) => a.id,
        ),
        table('Bandi visibili', open, [
          ['Bando', (c) => c.version.title],
          ['Ente', (c) => c.version.funder],
          ['Chiude il', (c) => day(c.version.closesOn)],
          ['Compatibilità', (c) => c.compatibility.label],
          ['Seguito', (c) => c.followed !== null],
        ]),
      ],
    };
  },
  one: async (prisma, access, id) => {
    const reach = reachOf(access);
    const a = await getApplication(prisma, access.orgId, id, reach);
    const expenses = await getExpenses(prisma, access.orgId, id, reach);
    return {
      title: a.title,
      sections: [
        facts('Domanda', [
          ['Stato', a.stateLabel],
          ['Il bando chiude il', day(a.closesOn)],
          ['Presentata il', day(a.submittedOn)],
          ['Protocollo', a.protocolNumber],
          ['Esito il', day(a.outcomeOn)],
          ['Importo ammesso', euro(a.admittedAmount)],
          ['Rendicontazione entro', day(a.reportingDueOn)],
          ['Rendicontata il', day(a.reportedOn)],
          ['Pratica', a.practice?.name],
          ['Preventivo ammissibile', euro(a.budget.eligibleTotal)],
          ['Spese ammissibili', euro(expenses.summary.eligible)],
        ]),
        table('Preventivo', a.budget.lines, [
          ['Categoria', (l) => l.categoryLabel],
          ['Descrizione', (l) => l.description],
          ['Imponibile', (l) => euro(l.amount)],
          ['IVA', (l) => euro(l.vatAmount)],
        ]),
        table('Spese', expenses.expenses, [
          ['Data', (e) => day(e.expenseDate)],
          ['Fornitore', (e) => e.supplier],
          ['Descrizione', (e) => e.description],
          ['Imponibile', (e) => euro(e.amount)],
          ['Pagata il', (e) => day(e.paidOn)],
          [
            'Da controllare',
            (e) =>
              e.checks
                .filter((c) => c.result !== 'OK')
                .map((c) => c.label)
                .join(', '),
          ],
          ['Annullata', (e) => e.cancelled !== null],
        ]),
      ],
    };
  },
};

const quantity = (r: { quantity: string; unitLabel: string }) => `${r.quantity} ${r.unitLabel}`;

const waste: Reader = {
  list: async (prisma, access, query) => {
    const actor = actorOf(access);
    const year = query.year ?? thisYear();
    const [overview, types, partners, register, stock, forms, deliveries, summary] =
      await Promise.all([
        getWasteOverview(prisma, actor),
        listWasteTypes(prisma, actor),
        listWastePartners(prisma, actor),
        listWasteRegister(prisma, actor, { year }),
        getWasteStock(prisma, actor),
        listWasteForms(prisma, actor),
        listWasteDeliveries(prisma, actor),
        getWasteSummary(prisma, actor, year),
      ]);
    return {
      choice: yearChoice('Anno del registro', year),
      sections: [
        facts('Situazione', [
          ['Numero RENTRI', overview.profile.rentriNumber],
          ['Iscritta il', day(overview.profile.rentriRegisteredOn)],
          ['Rifiuti da confermare', overview.counts.toConfirm],
          ['Formulari in attesa della quarta copia', overview.counts.openForms],
          ['Formulari oltre i tre mesi', overview.counts.overdueForms],
          [`Righe del riepilogo ${year}`, summary.lines.length],
        ]),
        table('Sedi', overview.sites, [
          ['Sede', (s) => s.name],
          ['Comune', (s) => s.municipality],
          ['Regime', (s) => s.regimeLabel],
          ['Addetti', (s) => s.employees],
        ]),
        table('Rifiuti', types, [
          ['Rifiuto', (t) => t.description],
          ['Sede', (t) => t.siteName],
          ['Codice EER', (t) => t.eerCode ?? t.proposedEer],
          ['Confermato', (t) => t.confirmed],
          ['Da controllare', (t) => warningsOf(t.warnings)],
        ]),
        table('Trasportatori e impianti', partners, [
          ['Nome', (p) => p.name],
          ['Tipo', (p) => p.kindLabel],
          ['Albo fino al', (p) => day(p.alboExpiresOn)],
          ['Autorizzazione fino al', (p) => day(p.authorizationExpiresOn)],
          ['Da controllare', (p) => warningsOf(p.warnings)],
        ]),
        table('Giacenze', stock, [
          ['Sede', (s) => s.siteName],
          ['Rifiuto', (s) => s.typeDescription],
          ['Giacenza', (s) => `${s.balance} ${s.unitLabel}`],
          ['Da avviare entro', (s) => day(s.leaveBy)],
          ['Da controllare', (s) => warningsOf(s.warnings)],
        ]),
        table(`Registro ${year}`, register, [
          ['N.', (r) => r.number],
          ['Data', (r) => day(r.operationOn)],
          ['Movimento', (r) => r.movementLabel],
          ['Rifiuto', (r) => r.typeDescription],
          ['Quantità', quantity],
          ['Annullato', (r) => r.voided !== null],
        ]),
        table('Formulari', forms, [
          ['Numero', (f) => f.number],
          ['Trasporto', (f) => day(f.transportOn)],
          ['Rifiuto', (f) => f.typeDescription],
          ['Quantità', quantity],
          ['Stato', (f) => f.stateLabel],
          ['Quarta copia entro', (f) => day(f.returnDueOn)],
        ]),
        table('Conferimenti', deliveries, [
          ['Data', (d) => day(d.deliveredOn)],
          ['Rifiuto', (d) => d.typeDescription],
          ['A chi', (d) => d.partner.name],
          ['Quantità', quantity],
          ['Annullato', (d) => d.cancelled !== null],
        ]),
      ],
    };
  },
};

const foodSafety: Reader = {
  list: async (prisma, access) => {
    const actor = { ...actorOf(access), seesAll: true };
    const [overview, readings, failures, lots, recalls] = await Promise.all([
      getFoodSafetyOverview(prisma, actor),
      listReadings(prisma, actor, {}),
      listNonConformities(prisma, actor),
      listLots(prisma, actor, {}),
      listRecalls(prisma, actor),
    ]);
    const points = overview.establishments.flatMap((e) =>
      e.points.map((p) => ({ ...p, establishment: e.name })),
    );
    return {
      sections: [
        table('Stabilimenti', overview.establishments, [
          ['Nome', (e) => e.name],
          ['Comune', (e) => e.municipality],
          ['Piano in vigore', (e) => (e.currentPlan ? `versione ${e.currentPlan.version}` : 'no')],
          ['Revisione entro', (e) => day(e.currentPlan?.reviewDueOn)],
          ['Non conformità aperte', (e) => e.openNonConformities],
          ['Da controllare', (e) => warningsOf(e.warnings)],
        ]),
        table('Punti di controllo', points, [
          ['Stabilimento', (p) => p.establishment],
          ['Punto', (p) => p.name],
          ['Tipo', (p) => POINT_KIND_LABELS[p.kind]],
          ['Frequenza', (p) => POINT_FREQUENCY_LABELS[p.frequency]],
          ['Minimo', (p) => p.minValue],
          ['Massimo', (p) => p.maxValue],
          ['Ultima rilevazione', (p) => day(p.lastReading?.measuredAt)],
          ['Attesa ora', (p) => p.due],
        ]),
        table('Rilevazioni degli ultimi 30 giorni', readings, [
          ['Data', (r) => day(r.measuredAt)],
          ['Punto', (r) => r.point.name],
          ['Valore', (r) => [r.value, r.unit].filter(Boolean).join(' ')],
          ['Conforme', (r) => r.conform],
          ['In ritardo', (r) => r.late],
          ['Annullata', (r) => r.voided !== null],
        ]),
        table('Non conformità', failures, [
          ['Numero', (n) => `${n.number}/${n.year}`],
          ['Aperta il', (n) => day(n.openedAt)],
          ['Descrizione', (n) => n.description],
          ['Stato', (n) => NC_STATE_LABELS[n.state]],
          [
            'Prodotto',
            (n) => (n.productDecision ? PRODUCT_DECISION_LABELS[n.productDecision] : null),
          ],
        ]),
        table('Lotti', lots, [
          ['Lotto', (l) => l.code],
          ['Prodotto', (l) => l.product],
          ['Prodotto il', (l) => day(l.producedOn)],
          ['Quantità', (l) => `${l.quantity} ${LOT_UNIT_LABELS[l.unit]}`],
          ['Stato', (l) => LOT_STATE_LABELS[l.state]],
          ['Da controllare', (l) => warningsOf(l.warnings)],
        ]),
        table('Ritiri e richiami', recalls, [
          ['Numero', (r) => `${r.number}/${r.year}`],
          ['Tipo', (r) => RECALL_KIND_LABELS[r.kind]],
          ['Aperto il', (r) => day(r.openedAt)],
          ['Stato', (r) => RECALL_STATE_LABELS[r.state]],
          ['Lotti', (r) => r.lots.map((l) => l.code).join(', ')],
          ['Da avvisare', (r) => r.toNotify],
        ]),
      ],
    };
  },
};

const winery: Reader = {
  list: async (prisma, access) => {
    const [overview, deadlines] = await Promise.all([
      getWineryOverview(prisma, actorOf(access)),
      openWineDeadlines(prisma, access.orgId),
    ]);
    return {
      sections: [
        table(
          'Cantine',
          overview.wineries,
          [
            ['Nome', (w) => w.name],
            ['Comune', (w) => w.municipality],
            ['Codice ICQRF', (w) => w.icqrfCode],
            ['Registro dal', (w) => day(w.registerStartOn)],
            ['Recipienti', (w) => w.vessels.length],
            ['Da controllare', (w) => warningsOf(w.warnings)],
          ],
          (w) => w.id,
        ),
        table('Prodotti', overview.products, [
          ['Nome', (p) => p.name],
          ['Denominazione', (p) => p.denomination],
          ['Annata', (p) => p.vintage],
          ['Biologico', (p) => p.organic],
        ]),
        table('Scadenze aperte', deadlines, [
          ['Scadenza', (d) => d.title],
          ['Entro', (d) => day(d.dueDate)],
        ]),
      ],
    };
  },
  one: async (prisma, access, id) => {
    const actor = actorOf(access);
    const [ledger, overview] = await Promise.all([
      getWineryLedger(prisma, actor, id),
      getWineryOverview(prisma, actor),
    ]);
    const vessels = overview.wineries.find((w) => w.id === id)?.vessels ?? [];
    return {
      title: ledger.winery.name,
      sections: [
        table('Recipienti', vessels, [
          ['Codice', (v) => v.code],
          ['Tipo', (v) => VESSEL_KIND_LABELS[v.kind]],
          ['Capienza (litri)', (v) => v.capacityLiters],
          ['Dismesso il', (v) => day(v.retiredAt)],
          ['Da controllare', (v) => warningsOf(v.warnings)],
        ]),
        table('Giacenze nei recipienti', ledger.balances.vessels, [
          ['Recipiente', (b) => b.code],
          ['Prodotto', (b) => b.productName],
          ['Litri', (b) => b.liters],
        ]),
        table('Giacenze confezionate', ledger.balances.packaged, [
          ['Prodotto', (b) => b.productName],
          ['Litri', (b) => b.liters],
        ]),
        table(ledger.truncated ? 'Ultime operazioni' : 'Operazioni', ledger.operations, [
          ['N.', (o) => `${o.number}/${o.year}`],
          ['Data', (o) => day(o.occurredOn)],
          ['Operazione', (o) => OPERATION_KIND_LABELS[o.kind]],
          [
            'Movimenti',
            (o) =>
              o.movements
                .map((m) => `${m.productName} ${m.liters} ${m.unit === 'KG' ? 'kg' : 'litri'}`)
                .join('; '),
          ],
          ['Annullata', (o) => o.voidedAt !== null],
          ['Da controllare', (o) => warningsOf(o.warnings)],
        ]),
      ],
    };
  },
};

const QUARTERS = 8;
/** This quarter and those before it. */
function quarters(): string[] {
  const now = quarterOf(todayInRome());
  const index = Number(now.slice(0, 4)) * 4 + Number(now.slice(-1)) - 1;
  return Array.from({ length: QUARTERS }, (_, i) => {
    const n = index - i;
    return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`;
  });
}
function yearChoice(label: string, year: number): Choice {
  const now = thisYear();
  const options = Array.from({ length: 6 }, (_, i) => String(now + 1 - i));
  return { key: 'year', label, value: String(year), options };
}

const excise: Reader = {
  list: async (prisma, access, query) => {
    const actor = actorOf(access);
    await requireExcise(prisma, access.orgId);
    const options = quarters();
    const quarter = query.quarter ?? options[0];
    const [overview, list, refund] = await Promise.all([
      getExciseOverview(prisma, actor, { quarter, archived: false }),
      listInvoices(prisma, actor, { cloudOcrAvailable: false }),
      getRefund(prisma, actor, quarter),
    ]);
    return {
      choice: { key: 'quarter', label: 'Trimestre', value: quarter, options },
      sections: [
        facts(`Rimborso ${quarter}`, [
          [
            'Tabella delle aliquote',
            refund.rateTable ? `versione ${refund.rateTable.version}` : 'non pubblicata',
          ],
          ['Litri', refund.totals.liters],
          ['Rimborso', euro(refund.totals.refund)],
          ['Problemi che bloccano', refund.blocking],
          ['Fatture da rivedere', refund.toReview],
          ['Cambiato dopo l’approvazione', refund.changed],
        ]),
        table('Da controllare', refund.anomalies, [
          ['Targa', (a) => a.plate],
          ['Che cosa', (a) => a.message],
          ['Blocca', (a) => a.blocking],
        ]),
        table('Veicoli', overview.vehicles, [
          ['Targa', (v) => v.plate],
          ['Tipo', (v) => v.kindLabel],
          ['Classe Euro', (v) => v.euroClass],
          ['Ammissibilità', (v) => v.eligibilityText],
          ['Stato', (v) => v.statusLabel],
        ]),
        table(`Letture ${quarter}`, overview.readings, [
          ['Targa', (r) => r.plate],
          ['Inizio', (r) => r.start],
          ['Fine', (r) => r.end],
          ['Totale', (r) => `${r.total} ${r.unitLabel}`],
        ]),
        table('Fatture', list.invoices, [
          ['Numero', (i) => i.number],
          ['Data', (i) => day(i.issueDate)],
          ['Fornitore', (i) => i.supplier],
          ['Litri di gasolio', (i) => i.dieselLiters],
          ['Stato', (i) => i.stateLabel],
          ['Letta con', (i) => i.readByLabel],
          ['Problemi che bloccano', (i) => i.blocking],
          ['Avvisi', (i) => i.warnings],
        ]),
        table(`Dichiarazioni ${quarter}`, refund.declarations, [
          ['Versione', (d) => d.version],
          ['Approvata il', (d) => day(d.approvedAt)],
          ['Litri', (d) => d.totalLiters],
          ['Rimborso', (d) => euro(d.totalRefund)],
          ['Inviata il', (d) => day(d.sent?.date)],
          ['Sostituita', (d) => d.superseded],
        ]),
      ],
    };
  },
};

/** What a register shows of an entry: the fields it declares, by their names. */
function entryText(kind: SectorRecordKind | undefined, data: Record<string, unknown>): string {
  return (kind?.fields ?? [])
    .map((f) => ({ label: f.label, value: fieldText(f, data[f.key]) }))
    .filter((f) => f.value !== '')
    .map((f) => `${f.label}: ${f.value}`)
    .join('; ');
}

function register(feature: SectorFeature): Reader {
  return {
    list: async (prisma, { orgId, userId, id }, query) => {
      // As through a delegation with READ alone: the whole register, without the people.
      const principal: Principal = {
        tenantId: orgId,
        userId,
        role: 'OPERATOR',
        customPermissions: null,
        delegation: { grantId: id, operations: ['READ'] },
      };
      const page = await new SectorRecordService(prisma).list(principal, {
        feature,
        channel: 'dashboard',
        state: 'all',
        page: query.page,
      });
      return {
        page: page.page,
        totalPages: page.totalPages,
        sections: [
          table(`${page.feature.label}: ${page.total}`, page.items, [
            ['Voce', (r) => r.kindLabel],
            ['Data', (r) => day(r.occurredOn)],
            ['Scadenza', (r) => day(r.dueDate)],
            ['Contenuto', (r) => entryText(sectorRecordKind(feature, r.kind), r.data)],
            ['Versione', (r) => r.version],
            ['Annullata', (r) => r.voided !== null],
          ]),
        ],
      };
    },
  };
}

const MODULES: Record<string, Reader> = {
  profile,
  land,
  pac,
  calls,
  waste,
  food_safety: foodSafety,
  winery,
  excise_refund: excise,
};

/** How a part is read; undefined for practices and archive, which have pages of their own. */
export function readerOf(part: string): Reader | undefined {
  if (part.startsWith('sector:')) return register(part.slice(7) as SectorFeature);
  return MODULES[part];
}
