import { createHash } from 'node:crypto';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import {
  sectionsPdf,
  tableFileFromRows,
  tableFileName,
  type PdfSection,
} from '../../shared/table-file.js';
import { zip, type ZipEntry } from '../../shared/zip.js';
import { todayInRome } from '../compliance/compliance.dates.js';
import { citedDocuments, italianDateTime, safeName } from '../documents/dossier-documents.js';
import { csvText } from '../sector/sector-records.export.js';

import {
  listWasteDeliveries,
  listWasteForms,
  listWasteRegister,
  type RegisterEntryView,
  type WasteDeliveryView,
  type WasteFormView,
} from './waste-register.service.js';
import {
  getWasteOverview,
  listWastePartners,
  listWasteTypes,
  requireWaste,
  WasteError,
  type WasteActor,
} from './waste.service.js';

import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 7B-3 (AGR-09): what leaves SinfonIA about the waste of a company.
 * - The register of a year (a site or all), as CSV, Excel or PDF: every line with its number, the
 *   voided ones with their reason.
 * - The yearly summary, a help to fill in the MUD: for each EER code what was produced, what left
 *   with a FIR or a delivery and to whom, what was in storage at the start and at the end of the
 *   year. SinfonIA never files the MUD.
 * - The dossier of a year: a ZIP with a PDF (registration, regimes, types, partners, register, FIRs,
 *   deliveries, summary, documents cited) and the files of the documents the person may see.
 * Every file is recorded with its SHA-256 in the register of the exports: «Verifica un file» says
 * whether a file is one of them, unchanged.
 */

export const WASTE_REGISTER_FEATURE = 'WASTE_REGISTER';
export const WASTE_SUMMARY_FEATURE = 'WASTE_SUMMARY';
export const WASTE_DOSSIER_FEATURE = 'WASTE_DOSSIER';
export const WASTE_PACKAGE_FEATURE = 'WASTE_PACKAGE';
const WASTE_FEATURES = [
  WASTE_REGISTER_FEATURE,
  WASTE_SUMMARY_FEATURE,
  WASTE_DOSSIER_FEATURE,
  WASTE_PACKAGE_FEATURE,
];
export const WASTE_DOSSIER_MAX_FILES = 300;
export const WASTE_DOSSIER_MAX_BYTES = 250 * 1024 * 1024;

export type WasteFileFormat = 'csv' | 'xlsx' | 'pdf';
export type WasteFile = { fileName: string; mimeType: string; content: Buffer; sha256: string };

type Db = PrismaClient;
type Unit = 'KG' | 'L';

const it = (d: string | null | undefined) =>
  d ? d.slice(0, 10).split('-').reverse().join('/') : '';
const num = (v: string) => Number(v);
const fmt = (n: number) =>
  (Math.round(n * 1000) / 1000).toLocaleString('it-IT', { maximumFractionDigits: 3 });
const UNIT_LABELS: Record<Unit, string> = { KG: 'kg', L: 'litri' };

/** A year that already started: the register of a future year is empty by definition. */
function yearOf(year: unknown, now: Date): number {
  const y = Number(year);
  const current = Number(todayInRome(now).slice(0, 4));
  if (!Number.isInteger(y) || y < 2000 || y > current) {
    throw new WasteError(`Anno non valido: scegli un anno fino al ${current}`);
  }
  return y;
}

async function companyName(db: PrismaLike, orgId: string): Promise<string> {
  const t = await db.tenant.findUnique({ where: { id: orgId }, select: { name: true } });
  return t?.name ?? '';
}

/** The files in the register of the exports and one line in the activity log, together. */
async function record(
  db: Db,
  actor: WasteActor,
  rows: Array<{ feature: string; format: string; fileName: string; sha256: string; rows: number }>,
  filters: Record<string, unknown>,
  eventType: string,
  payload: Record<string, unknown>,
) {
  const by = actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {};
  await withTransaction(db, async (tx) => {
    await tx.registerExport.createMany({
      data: rows.map((r) => ({
        orgId: actor.orgId,
        ...r,
        filters: { ...filters, ...by },
        createdBy: actor.userId,
      })),
    });
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType,
      payload: { ...filters, ...payload, ...by },
    });
  });
}

async function asFile(title: string, rows: string[][], format: WasteFileFormat) {
  if (format === 'csv') {
    return {
      fileName: tableFileName(title, 'xlsx').replace(/\.xlsx$/, '.csv'),
      mimeType: 'text/csv; charset=utf-8',
      content: Buffer.from(csvText(rows), 'utf8'),
    };
  }
  return tableFileFromRows({ title, rows, format });
}

// --- register ------------------------------------------------------------------------------------

const REGISTER_HEADER = [
  'N.',
  'Data',
  'Sede',
  'Movimento',
  'Codice EER',
  'Pericoloso',
  'Rifiuto',
  'Stato fisico',
  'Quantità',
  'Unità',
  'Operazione R/D',
  'FIR',
  'Annotazioni',
  'Annullata il',
  'Motivo dell’annullamento',
];

function registerRows(entries: RegisterEntryView[]): string[][] {
  const sorted = [...entries].sort(
    (a, b) => a.siteName.localeCompare(b.siteName, 'it') || a.year - b.year || a.number - b.number,
  );
  return [
    REGISTER_HEADER,
    ...sorted.map((e) => [
      `${e.number}/${e.year}`,
      it(e.operationOn),
      e.siteName,
      e.movementLabel,
      e.eerCode,
      e.hazardous ? 'sì' : 'no',
      e.typeDescription,
      e.physicalStateLabel ?? '',
      fmt(num(e.quantity)),
      e.unitLabel,
      e.destinationOp ?? '',
      e.form ? e.form.number : '',
      e.notes ?? '',
      e.voided ? it(e.voided.at) : '',
      e.voided?.reason ?? '',
    ]),
  ];
}

/** The register of a year, of a site or of all, as a file recorded among the exports. */
export async function exportWasteRegister(
  db: Db,
  actor: WasteActor,
  input: { year: unknown; siteId?: string; format: WasteFileFormat },
  now = new Date(),
): Promise<WasteFile> {
  await requireWaste(db, actor.orgId);
  const year = yearOf(input.year, now);
  let siteName: string | null = null;
  if (input.siteId) {
    const site = await db.wasteSite.findFirst({
      where: { id: input.siteId, orgId: actor.orgId },
      select: { name: true },
    });
    if (!site) throw new WasteError('Sede non trovata', 404, 'WASTE_SITE_NOT_FOUND');
    siteName = site.name;
  }
  const entries = await listWasteRegister(db, actor, { year, siteId: input.siteId });
  const company = await companyName(db, actor.orgId);
  const title = `Registro di carico e scarico ${year} ${siteName ?? 'tutte le sedi'} ${company}`;
  const file = await asFile(title, registerRows(entries), input.format);
  const sha256 = createHash('sha256').update(file.content).digest('hex');
  await record(
    db,
    actor,
    [
      {
        feature: WASTE_REGISTER_FEATURE,
        format: input.format,
        fileName: file.fileName,
        sha256,
        rows: entries.length,
      },
    ],
    { year, siteId: input.siteId ?? null },
    'WASTE_REGISTER_EXPORTED',
    { fileName: file.fileName, sha256, rows: entries.length },
  );
  return { ...file, sha256 };
}

// --- yearly summary ------------------------------------------------------------------------------

export type WasteSummaryLine = {
  eerCode: string;
  hazardous: boolean;
  description: string;
  unit: Unit;
  unitLabel: string;
  stockAtStart: string;
  produced: string;
  withForms: string;
  withDeliveries: string;
  otherUnloads: string;
  stockAtEnd: string;
  destinations: Array<{
    name: string;
    operation: string | null;
    quantity: string;
    via: 'FIR' | 'CONFERIMENTO';
  }>;
};

export type WasteSummary = {
  year: number;
  lines: WasteSummaryLine[];
  forms: number;
  deliveries: number;
  /** What a person should know before using it. */
  notes: string[];
};

type Totals = { start: number; produced: number; forms: number; deliveries: number; other: number };
type Line = {
  eerCode: string;
  hazardous: boolean;
  description: string;
  unit: Unit;
  n: Totals;
  destinations: Map<
    string,
    { name: string; operation: string | null; via: 'FIR' | 'CONFERIMENTO'; q: number }
  >;
};

/**
 * The year by EER code and unit, from the register (lines not voided): a help to fill in the MUD.
 * The storage at the start counts every line before the year, the one at the end every line up to
 * 31 December. The destinations come from the FIRs (the accepted quantity once the fourth copy is
 * back) and from the deliveries of the year.
 */
export async function getWasteSummary(
  db: Db,
  actor: WasteActor,
  yearInput: unknown,
  now = new Date(),
): Promise<WasteSummary> {
  await requireWaste(db, actor.orgId);
  const year = yearOf(yearInput, now);
  const start = new Date(`${year}-01-01T00:00:00Z`);
  const end = new Date(`${year}-12-31T00:00:00Z`);
  const [entries, forms, deliveries] = await Promise.all([
    db.wasteRegisterEntry.findMany({
      where: { orgId: actor.orgId, voidedAt: null, operationOn: { lte: end } },
      select: {
        eerCode: true,
        hazardous: true,
        unit: true,
        movement: true,
        quantity: true,
        operationOn: true,
        formId: true,
        deliveryId: true,
        type: { select: { description: true } },
      },
    }),
    db.wasteForm.findMany({
      where: {
        orgId: actor.orgId,
        state: { not: 'CANCELLED' },
        transportOn: { gte: start, lte: end },
      },
      select: {
        eerCode: true,
        unit: true,
        quantity: true,
        acceptedQuantity: true,
        destinationOp: true,
        plant: { select: { name: true } },
      },
    }),
    db.wasteDelivery.findMany({
      where: { orgId: actor.orgId, cancelledAt: null, deliveredOn: { gte: start, lte: end } },
      select: {
        unit: true,
        quantity: true,
        partner: { select: { name: true } },
        type: { select: { eerCode: true } },
      },
    }),
  ]);
  const lines = new Map<string, Line>();
  const lineOf = (eerCode: string, unit: Unit, hazardous: boolean, description: string) => {
    const key = `${eerCode}|${unit}`;
    let l = lines.get(key);
    if (!l) {
      l = {
        eerCode,
        hazardous,
        description,
        unit,
        n: { start: 0, produced: 0, forms: 0, deliveries: 0, other: 0 },
        destinations: new Map(),
      };
      lines.set(key, l);
    }
    return l;
  };
  for (const e of entries) {
    const l = lineOf(e.eerCode, e.unit, e.hazardous, e.type.description);
    const q = Number(e.quantity.toString());
    if (e.operationOn < start) {
      l.n.start += e.movement === 'LOAD' ? q : -q;
    } else if (e.movement === 'LOAD') {
      l.n.produced += q;
    } else if (e.formId) {
      l.n.forms += q;
    } else if (e.deliveryId) {
      l.n.deliveries += q;
    } else {
      l.n.other += q;
    }
  }
  const addDestination = (
    line: Line | undefined,
    name: string,
    operation: string | null,
    via: 'FIR' | 'CONFERIMENTO',
    q: number,
  ) => {
    if (!line) return;
    const key = `${via}|${name}|${operation ?? ''}`;
    const d = line.destinations.get(key) ?? { name, operation, via, q: 0 };
    d.q += q;
    line.destinations.set(key, d);
  };
  for (const f of forms) {
    addDestination(
      lines.get(`${f.eerCode}|${f.unit}`),
      f.plant.name,
      f.destinationOp,
      'FIR',
      Number((f.acceptedQuantity ?? f.quantity).toString()),
    );
  }
  for (const d of deliveries) {
    addDestination(
      d.type.eerCode ? lines.get(`${d.type.eerCode}|${d.unit}`) : undefined,
      d.partner.name,
      null,
      'CONFERIMENTO',
      Number(d.quantity.toString()),
    );
  }
  const out: WasteSummaryLine[] = [...lines.values()]
    .map((l) => ({
      eerCode: l.eerCode,
      hazardous: l.hazardous,
      description: l.description,
      unit: l.unit,
      unitLabel: UNIT_LABELS[l.unit],
      stockAtStart: fmt(l.n.start),
      produced: fmt(l.n.produced),
      withForms: fmt(l.n.forms),
      withDeliveries: fmt(l.n.deliveries),
      otherUnloads: fmt(l.n.other),
      stockAtEnd: fmt(l.n.start + l.n.produced - l.n.forms - l.n.deliveries - l.n.other),
      destinations: [...l.destinations.values()].map((d) => ({
        name: d.name,
        operation: d.operation,
        quantity: fmt(d.q),
        via: d.via,
      })),
    }))
    // A code with nothing in the year and nothing in storage has nothing to say.
    .filter((l) =>
      [l.stockAtStart, l.produced, l.withForms, l.withDeliveries, l.otherUnloads].some(
        (v) => v !== '0',
      ),
    )
    .sort((a, b) => a.eerCode.localeCompare(b.eerCode) || a.unit.localeCompare(b.unit));
  const notes = [
    'Un aiuto per compilare il MUD, dal registro di SinfonIA: SinfonIA non presenta il MUD. Controlla i dati con chi lo compila.',
    'Per i FIR con la quarta copia tornata conta la quantità accettata dall’impianto.',
  ];
  if (out.some((l) => l.unit === 'L')) {
    notes.push(
      'Alcune quantità sono in litri: il MUD chiede di norma i kg, vanno convertite con la densità del rifiuto.',
    );
  }
  if (out.some((l) => l.otherUnloads !== '0')) {
    notes.push(
      'Ci sono scarichi scritti a mano, senza FIR né conferimento: controlla a chi sono andati.',
    );
  }
  return { year, lines: out, forms: forms.length, deliveries: deliveries.length, notes };
}

const SUMMARY_HEADER = [
  'Codice EER',
  'Pericoloso',
  'Rifiuto',
  'Unità',
  'In deposito al 1° gennaio',
  'Prodotto nell’anno',
  'Uscito con FIR',
  'Uscito con conferimenti',
  'Altri scarichi',
  'In deposito al 31 dicembre',
  'Destinatari',
];

function summaryRows(s: WasteSummary): string[][] {
  return [
    SUMMARY_HEADER,
    ...s.lines.map((l) => [
      l.eerCode,
      l.hazardous ? 'sì' : 'no',
      l.description,
      l.unitLabel,
      l.stockAtStart,
      l.produced,
      l.withForms,
      l.withDeliveries,
      l.otherUnloads,
      l.stockAtEnd,
      l.destinations
        .map(
          (d) =>
            `${d.name}${d.operation ? ` (${d.operation})` : ''}: ${d.quantity} ${l.unitLabel}${
              d.via === 'CONFERIMENTO' ? ' con conferimento' : ''
            }`,
        )
        .join('; '),
    ]),
  ];
}

/** The yearly summary as a file recorded among the exports. */
export async function exportWasteSummary(
  db: Db,
  actor: WasteActor,
  input: { year: unknown; format: WasteFileFormat },
  now = new Date(),
): Promise<WasteFile> {
  const summary = await getWasteSummary(db, actor, input.year, now);
  const company = await companyName(db, actor.orgId);
  const title = `Riepilogo rifiuti ${summary.year} per il MUD ${company}`;
  const file = await asFile(title, summaryRows(summary), input.format);
  const sha256 = createHash('sha256').update(file.content).digest('hex');
  await record(
    db,
    actor,
    [
      {
        feature: WASTE_SUMMARY_FEATURE,
        format: input.format,
        fileName: file.fileName,
        sha256,
        rows: summary.lines.length,
      },
    ],
    { year: summary.year },
    'WASTE_SUMMARY_EXPORTED',
    { fileName: file.fileName, sha256, rows: summary.lines.length },
  );
  return { ...file, sha256 };
}

// --- dossier -------------------------------------------------------------------------------------

export type WasteDossier = { fileName: string; content: Buffer; sha256: string; pdfSha256: string };

const inYear = (iso: string, year: number) => iso.slice(0, 4) === String(year);
const criterionLabel = (c: string | null) =>
  c === 'TIME' ? 'temporale (3 mesi)' : c === 'QUANTITY' ? 'quantitativo' : '';

/** The dossier of a year: the PDF and the files of the documents cited, in a ZIP. */
export async function createWasteDossier(
  db: Db,
  storage: StorageService,
  actor: WasteActor,
  yearInput: unknown,
  now = new Date(),
): Promise<WasteDossier> {
  await requireWaste(db, actor.orgId);
  const year = yearOf(yearInput, now);
  const [overview, types, partners, entries, allForms, allDeliveries, summary, company] =
    await Promise.all([
      getWasteOverview(db, actor),
      listWasteTypes(db, actor),
      listWastePartners(db, actor, now),
      listWasteRegister(db, actor, { year }),
      listWasteForms(db, actor, now),
      listWasteDeliveries(db, actor),
      getWasteSummary(db, actor, year, now),
      companyName(db, actor.orgId),
    ]);
  const [author, delegate] = await Promise.all([
    db.user.findUnique({ where: { id: actor.userId }, select: { email: true } }),
    actor.actorOrgId
      ? db.tenant.findUnique({ where: { id: actor.actorOrgId }, select: { name: true } })
      : null,
  ]);
  const forms: WasteFormView[] = allForms.filter((f) => inYear(f.transportOn, year)).reverse();
  const deliveries: WasteDeliveryView[] = allDeliveries
    .filter((d) => inYear(d.deliveredOn, year))
    .reverse();
  const activePartners = partners.filter((x) => !x.archivedAt);
  const activeTypes = types.filter((t) => !t.archivedAt);
  const sites = overview.sites.filter((s) => !s.archivedAt);
  const p = overview.profile;

  const docs = await citedDocuments(db, actor, [
    { id: p.registrationDocument?.id ?? null, where: 'iscrizione al RENTRI' },
    ...sites.map((s) => ({
      id: s.lastScreening?.confirmDocument?.id ?? null,
      where: `regime di ${s.name}`,
    })),
    ...activeTypes.map((t) => ({
      id: t.analysisDocument?.id ?? null,
      where: `analisi di ${t.description}`,
    })),
    ...activePartners.map((x) => ({ id: x.document?.id ?? null, where: x.name })),
    ...forms.flatMap((f) => [
      { id: f.document?.id ?? null, where: `FIR n. ${f.number}` },
      { id: f.returnDocument?.id ?? null, where: `quarta copia del FIR n. ${f.number}` },
    ]),
    ...deliveries.map((d) => ({
      id: d.document?.id ?? null,
      where: `conferimento del ${it(d.deliveredOn)}`,
    })),
  ]);
  const withFile = docs.listed.filter((d) => d.file);
  if (withFile.length > WASTE_DOSSIER_MAX_FILES) {
    throw new WasteError(
      `Il fascicolo avrebbe troppi file (${withFile.length}, al massimo ${WASTE_DOSSIER_MAX_FILES})`,
      409,
      'WASTE_DOSSIER_TOO_LARGE',
    );
  }
  const bytes = withFile.reduce((sum, d) => sum + (d.file?.fileSize ?? 0), 0);
  if (bytes > WASTE_DOSSIER_MAX_BYTES) {
    throw new WasteError(
      `Il fascicolo sarebbe troppo grande (${Math.ceil(bytes / 1024 / 1024)} MB, al massimo ${
        WASTE_DOSSIER_MAX_BYTES / 1024 / 1024
      } MB)`,
      409,
      'WASTE_DOSSIER_TOO_LARGE',
    );
  }
  const ref = (id: string | null | undefined) => docs.label(id ?? null);
  const sections: PdfSection[] = [
    {
      heading: 'Iscrizione al RENTRI',
      note: 'Come l’ha scritta l’azienda: SinfonIA non fa l’iscrizione.',
      rows: [
        ['Voce', 'Valore'],
        ['Numero di iscrizione', p.rentriNumber ?? 'non indicato'],
        ['Iscritta il', it(p.rentriRegisteredOn)],
        ['Cancellata il', it(p.rentriCancelledOn)],
        ['Chi la gestisce', p.managedBy ?? ''],
        ['Contributo annuo', p.annualFee ? `${p.annualFee} €` : ''],
        ['Pagato il', it(p.feePaidOn)],
        ['Ricevuta', ref(p.registrationDocument?.id)],
      ],
    },
    {
      heading: 'Sedi e regime confermato',
      note: 'Il regime lo conferma una persona dopo la verifica guidata, che dà solo indicazioni.',
      rows: [
        [
          'Sede',
          'Comune',
          'Deposito',
          'Criterio del deposito',
          'Regime',
          'Confermato il',
          'Su che cosa si basa',
          'Documento',
        ],
        ...sites.map((s) => [
          s.name,
          [s.municipality, s.province].filter(Boolean).join(' '),
          s.storage ?? '',
          criterionLabel(s.storageCriterion),
          s.regimeLabel ?? 'non confermato',
          it(s.regimeConfirmedAt),
          s.lastScreening?.confirmNote ?? '',
          ref(s.lastScreening?.confirmDocument?.id),
        ]),
      ],
    },
    {
      heading: 'Tipologie di rifiuto',
      rows: [
        [
          'Rifiuto',
          'Sede',
          'Codice EER',
          'Pericoloso',
          'Caratteristiche HP',
          'Stato fisico',
          'Operazione',
          'Codice confermato il',
          'Analisi',
        ],
        ...activeTypes.map((t) => [
          t.description,
          t.siteName ?? 'tutte',
          t.eerCode ?? `${t.proposedEer ?? ''} (proposto, da confermare)`,
          t.hazardous === null ? '' : t.hazardous ? 'sì' : 'no',
          t.hazardClasses.join(', '),
          t.physicalStateLabel ?? '',
          t.destinationOp ?? '',
          it(t.confirmedAt),
          ref(t.analysisDocument?.id),
        ]),
      ],
    },
    {
      heading: 'Trasportatori, impianti e raccolta',
      rows: [
        [
          'Tipo',
          'Nome',
          'Albo',
          'Categorie',
          'Scade',
          'Autorizzazione',
          'Scade',
          'Operazioni',
          'Codici accettati',
          'Convenzione',
          'Scade',
          'Documento',
        ],
        ...activePartners.map((x) => [
          x.kindLabel,
          x.name,
          x.alboNumber ?? '',
          x.alboCategories.join(', '),
          it(x.alboExpiresOn),
          x.authorizationNumber ?? '',
          it(x.authorizationExpiresOn),
          x.operations.join(', '),
          x.acceptedEer.join(', '),
          x.agreementNumber ?? '',
          it(x.agreementExpiresOn),
          ref(x.document?.id),
        ]),
      ],
    },
    {
      heading: `Registro di carico e scarico ${year}`,
      note: 'Le righe annullate restano, con il motivo.',
      rows: registerRows(entries),
    },
    {
      heading: `FIR ${year}`,
      note: 'I FIR come li ha l’azienda: SinfonIA non li emette e non li vidima.',
      rows: [
        [
          'Numero',
          'Trasporto',
          'Sede',
          'Codice EER',
          'Quantità',
          'Operazione',
          'Trasportatore',
          'Impianto',
          'Stato',
          'Quarta copia entro',
          'Tornata il',
          'Quantità accettata',
          'Copia',
          'Quarta copia',
        ],
        ...forms.map((f) => [
          f.number,
          it(f.transportOn),
          f.siteName,
          f.eerCode,
          `${fmt(num(f.quantity))} ${f.unitLabel}${f.estimated ? ' (da verificare a destino)' : ''}`,
          f.destinationOp,
          f.ownTransport ? 'conto proprio' : (f.transporter?.name ?? ''),
          f.plant.name,
          f.cancelReason ? `${f.stateLabel}: ${f.cancelReason}` : f.stateLabel,
          it(f.returnDueOn),
          it(f.returnedOn),
          f.acceptedQuantity ? `${fmt(num(f.acceptedQuantity))} ${f.unitLabel}` : '',
          ref(f.document?.id),
          ref(f.returnDocument?.id),
        ]),
      ],
    },
    {
      heading: `Conferimenti senza FIR ${year}`,
      rows: [
        [
          'Data',
          'Sede',
          'Circuito o centro di raccolta',
          'Codice EER',
          'Quantità',
          'Ricevuta',
          'Documento',
          'Annullato',
        ],
        ...deliveries.map((d) => [
          it(d.deliveredOn),
          d.siteName,
          d.partner.name,
          d.eerCode ?? '',
          `${fmt(num(d.quantity))} ${d.unitLabel}`,
          d.receiptNumber ?? '',
          ref(d.document?.id),
          d.cancelled ? `${it(d.cancelled.at)}: ${d.cancelled.reason}` : '',
        ]),
      ],
    },
    {
      heading: `Riepilogo ${year} per il MUD`,
      note: summary.notes.join(' '),
      rows: summaryRows(summary),
    },
    {
      heading: 'Documenti citati',
      note:
        docs.reserved > 0
          ? `Documenti riservati non inclusi: ${docs.reserved}.`
          : 'I file sono nella cartella «documenti» del pacchetto ZIP.',
      rows: [
        ['Rif.', 'Documento', 'Dove', 'File', 'SHA-256'],
        ...docs.listed.map((d) => [
          d.ref,
          d.title,
          [...d.where].join(', '),
          d.file?.fileName ?? 'senza file',
          d.file?.contentHash ?? '',
        ]),
      ],
    },
  ];

  const createdAt = italianDateTime(now);
  const who = actor.actorOrgId
    ? `${delegate?.name ?? 'un’organizzazione'} con la delega dell’azienda`
    : (author?.email ?? 'una persona dell’azienda');
  const title = `Fascicolo rifiuti ${year} – ${company}`;
  const pdf = await sectionsPdf({
    title,
    cover: [
      `Azienda: ${company}`,
      `Anno: ${year}`,
      `Sedi: ${sites.length} · tipologie: ${activeTypes.length} · righe di registro: ${entries.length} · FIR: ${forms.length} · conferimenti: ${deliveries.length}`,
      `Creato il ${createdAt} da ${who}`,
      'Estratto di SinfonIA: riporta quello che è registrato in SinfonIA al momento della creazione. Non è un attestato e non sostituisce il registro, il RENTRI, i FIR né il MUD.',
      'L’impronta SHA-256 di questo file e del pacchetto ZIP restano registrate in SinfonIA: «Verifica un file» nella sezione Rifiuti dice se un file è uno di questi, senza modifiche.',
    ],
    footer: `${title} – creato il ${createdAt} – estratto di SinfonIA`,
    sections,
  });
  const pdfSha256 = createHash('sha256').update(pdf).digest('hex');
  const base = tableFileName(
    `Fascicolo rifiuti ${year} ${company} ${now.toISOString().slice(0, 10)}`,
    'pdf',
  )
    .slice(0, -'.pdf'.length)
    .slice(0, 180);
  const pdfName = `${base}.pdf`;
  const files: ZipEntry[] = [{ name: pdfName, content: pdf }];
  const documents: Array<{
    ref: string;
    title: string;
    citedIn: string[];
    fileName: string | null;
    sha256: string | null;
    path: string | null;
  }> = [];
  for (const d of docs.listed) {
    if (!d.file) {
      documents.push({
        ref: d.ref,
        title: d.title,
        citedIn: [...d.where],
        fileName: null,
        sha256: null,
        path: null,
      });
      continue;
    }
    const content = await storage.read(actor.orgId, d.file.storagePath);
    // The file must be the one recorded: a changed or damaged copy never leaves.
    if (createHash('sha256').update(content).digest('hex') !== d.file.contentHash) {
      throw new WasteError(
        `Il file del documento ${d.ref} non corrisponde all’impronta registrata: il fascicolo non è stato creato`,
        409,
        'WASTE_DOSSIER_FILE_CHANGED',
      );
    }
    const path = `documenti/${d.ref} ${safeName(d.file.fileName)}`;
    files.push({ name: path, content });
    documents.push({
      ref: d.ref,
      title: d.title,
      citedIn: [...d.where],
      fileName: d.file.fileName,
      sha256: d.file.contentHash,
      path,
    });
  }
  const manifest = {
    kind: 'SinfonIA – fascicolo rifiuti',
    company,
    year,
    createdAt: now.toISOString(),
    preparedBy: who,
    pdf: { path: pdfName, sha256: pdfSha256 },
    documents,
    reservedDocuments: docs.reserved,
  };
  const index = [
    title,
    `Creato il ${createdAt} da ${who}`,
    '',
    pdfName,
    `  SHA-256 ${pdfSha256}`,
    '',
    ...documents.flatMap((d) => [
      `${d.ref} ${d.title} (${d.citedIn.join(', ')})`,
      d.path ? `  ${d.path}\n  SHA-256 ${d.sha256 ?? ''}` : '  senza file',
    ]),
    ...(docs.reserved > 0 ? ['', `Documenti riservati non inclusi: ${docs.reserved}`] : []),
    '',
    'Ogni impronta SHA-256 si può ricalcolare sul file: se coincide, il file è lo stesso.',
  ].join('\n');
  files.push(
    { name: 'manifest.json', content: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
    { name: 'INDICE.txt', content: Buffer.from(index, 'utf8') },
  );
  const content = zip(files, now);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const fileName = `${base}.zip`;
  await record(
    db,
    actor,
    [
      {
        feature: WASTE_DOSSIER_FEATURE,
        format: 'pdf',
        fileName: pdfName,
        sha256: pdfSha256,
        rows: entries.length,
      },
      {
        feature: WASTE_PACKAGE_FEATURE,
        format: 'zip',
        fileName,
        sha256,
        rows: withFile.length,
      },
    ],
    { year },
    'WASTE_DOSSIER_EXPORTED',
    { fileName, sha256, pdfSha256, files: withFile.length },
  );
  return { fileName, content, sha256, pdfSha256 };
}

// --- exports and their check ---------------------------------------------------------------------

export type WasteExportRow = {
  id: string;
  kind: 'register' | 'summary' | 'dossier' | 'package';
  fileName: string;
  format: string;
  sha256: string;
  year: number | null;
  createdAt: string;
  by: string | null;
};

const KIND_OF: Record<string, WasteExportRow['kind']> = {
  [WASTE_REGISTER_FEATURE]: 'register',
  [WASTE_SUMMARY_FEATURE]: 'summary',
  [WASTE_DOSSIER_FEATURE]: 'dossier',
  [WASTE_PACKAGE_FEATURE]: 'package',
};

/** The files created about waste, newest first; who made them only for the company itself. */
export async function listWasteExports(db: Db, actor: WasteActor): Promise<WasteExportRow[]> {
  await requireWaste(db, actor.orgId);
  const rows = await db.registerExport.findMany({
    where: { orgId: actor.orgId, feature: { in: WASTE_FEATURES } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const users =
    !actor.actorOrgId && ids.length > 0
      ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })
      : [];
  const who = new Map(users.map((u) => [u.id, u.email]));
  return rows.map((r) => {
    const filters = (r.filters ?? {}) as { year?: unknown; actorOrgId?: unknown };
    return {
      id: r.id,
      kind: KIND_OF[r.feature] ?? 'register',
      fileName: r.fileName,
      format: r.format,
      sha256: r.sha256,
      year: typeof filters.year === 'number' ? filters.year : null,
      createdAt: r.createdAt.toISOString(),
      by: filters.actorOrgId
        ? 'con una delega'
        : r.createdBy
          ? (who.get(r.createdBy) ?? null)
          : null,
    };
  });
}

/** Whether a file is one of those created about waste: the same SHA-256. */
export async function verifyWasteFile(
  db: Db,
  actor: WasteActor,
  content: Buffer,
): Promise<{ sha256: string; match: { fileName: string; createdAt: string } | null }> {
  await requireWaste(db, actor.orgId);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const found = await db.registerExport.findFirst({
    where: { orgId: actor.orgId, feature: { in: WASTE_FEATURES }, sha256 },
    orderBy: { createdAt: 'asc' },
  });
  return {
    sha256,
    match: found ? { fileName: found.fileName, createdAt: found.createdAt.toISOString() } : null,
  };
}
