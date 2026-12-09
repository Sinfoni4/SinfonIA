import { createHash } from 'node:crypto';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectionsPdf, tableFileName, type PdfSection } from '../../shared/table-file.js';
import { zip, type ZipEntry } from '../../shared/zip.js';
import { documentWhere } from '../land/land-tenure.js';
import { personLabel } from '../sector/sector-records.service.js';

import { requireGrants } from './call-company.service.js';
import { CallError } from './call-content.js';
import {
  APPLICATION_STATE_LABELS,
  centsOf,
  euroOf,
  event,
  getApplication,
  italianEuro,
  type ApplicationActor,
  type ApplicationView,
} from './grant-application.service.js';
import { CHECK_RESULT_LABELS, getExpenses, type ExpensesView } from './grant-expense.service.js';

import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaLike } from '../../data/types/prisma.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 7A-2b (AGR-11): the reporting dossier of an application, a ZIP with
 * - a PDF: the call (with the SHA-256 of its source), the application and its history, the budget
 *   as submitted (with its SHA-256), the expenses with their checks, the summary by category and
 *   the documents cited, each with the SHA-256 of its file;
 * - the files of the documents the person may see (a reserved one is listed as «documento
 *   riservato», without title nor file), a manifest.json and an INDICE.txt.
 * It is marked «bozza» until the application is reported. The SHA-256 of the PDF and of the ZIP
 * stay in the register of the exports: «Verifica un file» says whether a file is one of them.
 * SinfonIA never sends it: whoever prepares it sends it to the body, as the body asks.
 */

export const GRANT_REPORT_PDF_FEATURE = 'GRANT_REPORT_DOSSIER';
export const GRANT_REPORT_ZIP_FEATURE = 'GRANT_REPORT_PACKAGE';
export const GRANT_REPORT_MAX_FILES = 300;
export const GRANT_REPORT_MAX_BYTES = 250 * 1024 * 1024;

export type ReportDossier = {
  fileName: string;
  content: Buffer;
  sha256: string;
  pdfSha256: string;
  draft: boolean;
};

const it = (d: string | null) => (d ? d.split('-').reverse().join('/') : '');
const euro = (value: string | null) => (value === null ? '' : italianEuro(centsOf(value)));
const italianDateTime = (d: Date) => {
  const [day = '', time = ''] = d
    .toLocaleString('sv-SE', { timeZone: 'Europe/Rome', hour12: false })
    .split(' ');
  return `${it(day)} ${time.slice(0, 5)}`;
};

/** A name that is safe inside a ZIP on every system: no folders, no reserved characters. */
function safeName(name: string): string {
  const cleaned = [...name]
    .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'file' : cleaned;
}

const EVENT_LABELS: Record<string, string> = {
  CREATED: 'Domanda creata',
  STATE: 'Stato',
  CHANGED: 'Modifica',
  BUDGET: 'Budget salvato',
  DEADLINE: 'Scadenza della rendicontazione',
  EXPENSE: 'Spesa registrata',
  EXPENSE_CHANGED: 'Spesa modificata',
  EXPENSE_CANCELLED: 'Spesa annullata',
  EXPENSE_VERIFIED: 'Spesa verificata',
  REPORT: 'Dossier di rendicontazione',
};

const stateName = (v: string | null) =>
  v && v in APPLICATION_STATE_LABELS
    ? APPLICATION_STATE_LABELS[v as keyof typeof APPLICATION_STATE_LABELS]
    : (v ?? '');

function eventText(e: ApplicationView['events'][number]): string {
  if (e.kind === 'STATE')
    return `${stateName(e.from)} → ${stateName(e.to)}${e.note ? ` · ${e.note}` : ''}`;
  if (e.kind === 'CHANGED') return `${e.note ?? ''}: ${e.from ?? '—'} → ${e.to ?? '—'}`;
  if (e.kind === 'DEADLINE') return `${it(e.to) || 'tolta'}${e.from ? ` (era ${it(e.from)})` : ''}`;
  return e.note ?? '';
}

/** The documents cited, numbered in order of appearance; those the person may not see apart. */
async function citedDocuments(
  db: PrismaLike,
  actor: ApplicationActor,
  uses: Array<{ id: string | null; where: string }>,
) {
  const order: string[] = [];
  const whereOf = new Map<string, Set<string>>();
  for (const u of uses) {
    if (!u.id) continue;
    if (!whereOf.has(u.id)) {
      order.push(u.id);
      whereOf.set(u.id, new Set());
    }
    whereOf.get(u.id)?.add(u.where);
  }
  const filter = documentWhere(actor.documents);
  const docs =
    order.length > 0 && filter
      ? await db.companyDocument.findMany({
          where: { ...filter, orgId: actor.orgId, id: { in: order } },
          select: { id: true, title: true, currentVersion: true, archivedAt: true },
        })
      : [];
  const seen = new Map(docs.map((d) => [d.id, d]));
  const files =
    docs.length > 0
      ? await db.companyDocumentVersion.findMany({
          where: { orgId: actor.orgId, documentId: { in: docs.map((d) => d.id) } },
          select: {
            documentId: true,
            version: true,
            fileName: true,
            mimeType: true,
            fileSize: true,
            contentHash: true,
            storagePath: true,
          },
        })
      : [];
  const fileOf = new Map(
    files
      .filter((f) => seen.get(f.documentId)?.currentVersion === f.version)
      .map((f) => [f.documentId, f]),
  );
  const visible = order.filter((id) => seen.has(id));
  const listed = visible.map((id, i) => {
    const d = seen.get(id);
    return {
      ref: `D${i + 1}`,
      documentId: id,
      title: `${d?.title ?? ''}${d?.archivedAt ? ' (archiviato)' : ''}`,
      where: whereOf.get(id) ?? new Set<string>(),
      file: fileOf.get(id) ?? null,
    };
  });
  const refOf = new Map<string, string>(listed.map((l) => [l.documentId, l.ref]));
  return {
    listed,
    reserved: order.length - visible.length,
    /** «D3», or «documento riservato» for one the person may not see. */
    label: (id: string | null) => (id ? (refOf.get(id) ?? 'documento riservato') : ''),
  };
}

/** The sections of the PDF. */
function sectionsOf(
  a: ApplicationView,
  x: ExpensesView,
  docs: Awaited<ReturnType<typeof citedDocuments>>,
  raw: Map<string, { invoice: string | null; payment: string | null }>,
  extra: {
    receipt: string | null;
    outcome: string | null;
    report: string | null;
  },
): PdfSection[] {
  const sections: PdfSection[] = [];
  sections.push({
    heading: 'Domanda',
    rows: [
      ['Voce', 'Valore'],
      ['Stato', a.stateLabel],
      ['Presentata il', it(a.submittedOn)],
      ['Protocollo', a.protocolNumber ?? ''],
      ['Ricevuta di presentazione', docs.label(extra.receipt)],
      ['Esito il', it(a.outcomeOn)],
      ['Documento dell’esito', docs.label(extra.outcome)],
      ['Importo ammesso', euro(a.admittedAmount)],
      [
        'Periodo delle spese ammissibili',
        a.eligibleFrom || a.eligibleTo
          ? `${it(a.eligibleFrom) || '…'} – ${it(a.eligibleTo) || '…'}`
          : 'non scritto sulla domanda',
      ],
      ['Scadenza della rendicontazione', it(a.reportingDueOn)],
      ['Rendicontata il', it(a.reportedOn)],
      ['Documento della rendicontazione', docs.label(extra.report)],
      ['IVA', a.vatEligible ? `ammessa${a.vatNote ? `: ${a.vatNote}` : ''}` : 'non ammessa'],
      ['Riferimento Odoo', a.odooRef ?? ''],
    ],
  });
  sections.push({
    heading: 'Budget presentato',
    note: a.budget.frozen
      ? `Fissato alla presentazione il ${italianDateTime(new Date(a.budget.frozen.at))} · impronta SHA-256 ${a.budget.frozen.sha256}`
      : 'Il budget non è ancora fissato: la domanda non è stata presentata.',
    rows: [
      ['Spesa ammissibile', 'Descrizione', 'Imponibile', 'IVA'],
      ...a.budget.lines.map((l) => [
        l.categoryLabel ?? '',
        l.description,
        euro(l.amount),
        euro(l.vatAmount),
      ]),
    ],
  });
  sections.push({
    heading: 'Spese',
    note: 'Le spese annullate restano, con il motivo, e non entrano nei totali.',
    rows: [
      [
        'Data',
        'Fornitore',
        'Fattura',
        'Descrizione',
        'Voce',
        'Imponibile',
        'IVA',
        'Pagamento',
        'Documenti',
        'Esito',
      ],
      ...x.expenses.map((e) => {
        const d = raw.get(e.id);
        return [
          it(e.expenseDate),
          `${e.supplier}${e.supplierVat ? ` (P.IVA ${e.supplierVat})` : ''}`,
          e.invoiceNumber ?? '',
          e.description,
          e.categoryLabel ?? '',
          euro(e.amount),
          euro(e.vatAmount),
          e.paidOn ? `${it(e.paidOn)} ${e.paymentMethodLabel ?? ''}`.trim() : 'non registrato',
          [
            d?.invoice ? `fattura ${docs.label(d.invoice)}` : '',
            d?.payment ? `pagamento ${docs.label(d.payment)}` : '',
          ]
            .filter(Boolean)
            .join(', '),
          e.cancelled
            ? `annullata: ${e.cancelled.reason}`
            : `${CHECK_RESULT_LABELS[e.outcome ?? 'OK']}${e.verified ? ' · verificata' : ''}`,
        ];
      }),
    ],
  });
  sections.push({
    heading: 'Riepilogo per voce',
    note: `Ammissibile = imponibile${x.vatEligible ? ' più IVA (ammessa)' : ' (IVA esclusa)'}.`,
    rows: [
      ['Voce', 'Budget', 'Imponibile', 'IVA', 'Ammissibile', 'Differenza', '%'],
      ...x.summary.categories.map((c) => [
        c.label,
        euro(c.budget),
        euro(c.amount),
        euro(c.vat),
        euro(c.eligible),
        euro(c.difference),
        c.percent === null ? '' : `${c.percent}%`,
      ]),
      [
        'Totale',
        euro(x.summary.budget),
        euro(x.summary.amount),
        euro(x.summary.vat),
        euro(x.summary.eligible),
        euro(euroOf(centsOf(x.summary.budget) - centsOf(x.summary.eligible))),
        x.summary.percent === null ? '' : `${x.summary.percent}%`,
      ],
    ],
  });
  const flagged = x.expenses.flatMap((e) =>
    e.checks
      .filter((c) => c.result !== 'OK')
      .map((c) => [
        it(e.expenseDate),
        `${e.supplier}${e.invoiceNumber ? ` n. ${e.invoiceNumber}` : ''}`,
        c.label,
        CHECK_RESULT_LABELS[c.result],
        c.reason,
        e.verified ? `verificata${e.verified.note ? `: ${e.verified.note}` : ''}` : '',
      ]),
  );
  sections.push({
    heading: 'Controlli da guardare',
    note: 'Controlli calcolati da SinfonIA al momento della creazione: sono un aiuto, non una decisione dell’ente. Sono elencati quelli con esito «attenzione» o «da verificare».',
    rows: [
      ['Data', 'Spesa', 'Controllo', 'Esito', 'Motivo', 'Verifica di una persona'],
      ...flagged,
    ],
  });
  sections.push({
    heading: 'Cronologia',
    rows: [
      ['Quando', 'Chi', 'Cosa', 'Dettaglio'],
      ...a.events.map((e) => [
        italianDateTime(new Date(e.at)),
        `${e.by ?? ''}${e.byDelegation ? ' (tramite delega)' : ''}`,
        EVENT_LABELS[e.kind] ?? e.kind,
        eventText(e),
      ]),
    ],
  });
  sections.push({
    heading: 'Documenti citati',
    note: [
      'L’impronta SHA-256 è quella del file della versione attuale di ogni documento dell’archivio: ricalcolata su una copia del file, dice se è lo stesso file.',
      docs.reserved === 1
        ? 'È citato anche un documento riservato, che chi ha creato il dossier non può vedere: non ne sono riportati né il titolo né il file.'
        : docs.reserved > 1
          ? `Sono citati anche ${docs.reserved} documenti riservati, che chi ha creato il dossier non può vedere: non ne sono riportati né il titolo né il file.`
          : '',
    ]
      .filter(Boolean)
      .join(' '),
    rows: [
      ['N.', 'Documento', 'Versione', 'File', 'SHA-256', 'Citato in'],
      ...docs.listed.map((d) => [
        d.ref,
        d.title,
        d.file ? String(d.file.version) : '',
        d.file?.fileName ?? '',
        d.file?.contentHash ?? '',
        [...d.where].join(', '),
      ]),
    ],
  });
  return sections;
}

/** The reporting dossier of an application: a ZIP with the PDF, the documents and a manifest. */
export async function createReportDossier(
  db: PrismaClient,
  storage: StorageService,
  actor: ApplicationActor,
  applicationId: string,
  now = new Date(),
): Promise<ReportDossier> {
  await requireGrants(db, actor.orgId);
  const [a, x, raw, tenant, author, delegate] = await Promise.all([
    getApplication(db, actor.orgId, applicationId, actor),
    getExpenses(db, actor.orgId, applicationId, actor),
    db.grantApplication.findFirst({
      where: { id: applicationId, orgId: actor.orgId },
      select: {
        receiptDocumentId: true,
        outcomeDocumentId: true,
        reportDocumentId: true,
        version: {
          select: {
            version: true,
            sourceUrl: true,
            sourceFileName: true,
            sourceSha256: true,
            call: { select: { owner: { select: { name: true } } } },
          },
        },
        expenses: {
          orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
          select: { id: true, invoiceDocumentId: true, paymentDocumentId: true },
        },
      },
    }),
    db.tenant.findUnique({ where: { id: actor.orgId }, select: { name: true } }),
    db.user.findUnique({ where: { id: actor.userId }, select: { id: true, email: true } }),
    actor.actorOrgId
      ? db.tenant.findUnique({ where: { id: actor.actorOrgId }, select: { name: true } })
      : null,
  ]);
  if (!raw) throw new CallError('Domanda non trovata', 404, 'APPLICATION_NOT_FOUND');

  const docs = await citedDocuments(db, actor, [
    { id: raw.receiptDocumentId, where: 'ricevuta di presentazione' },
    { id: raw.outcomeDocumentId, where: 'esito' },
    { id: raw.reportDocumentId, where: 'rendicontazione' },
    ...raw.expenses.flatMap((e) => [
      { id: e.invoiceDocumentId, where: 'fattura' },
      { id: e.paymentDocumentId, where: 'prova del pagamento' },
    ]),
  ]);
  const withFile = docs.listed.filter((d) => d.file);
  if (withFile.length > GRANT_REPORT_MAX_FILES) {
    throw new CallError(
      `Il dossier avrebbe troppi file (${withFile.length}, al massimo ${GRANT_REPORT_MAX_FILES})`,
      409,
      'REPORT_TOO_LARGE',
    );
  }
  const bytes = withFile.reduce((sum, d) => sum + (d.file?.fileSize ?? 0), 0);
  if (bytes > GRANT_REPORT_MAX_BYTES) {
    throw new CallError(
      `Il dossier sarebbe troppo grande (${Math.ceil(bytes / 1024 / 1024)} MB, al massimo ${
        GRANT_REPORT_MAX_BYTES / 1024 / 1024
      } MB)`,
      409,
      'REPORT_TOO_LARGE',
    );
  }

  const draft = a.reportedOn === null;
  const createdAt = italianDateTime(now);
  const who = `${author ? personLabel(author) : 'una persona'}${
    delegate ? ` tramite la delega a ${delegate.name}` : ''
  }`;
  const company = tenant?.name ?? '';
  const title = `${draft ? 'BOZZA – ' : ''}Rendicontazione – ${a.title} – ${company}`;
  const source = raw.version;
  const pdf = await sectionsPdf({
    title,
    cover: [
      `Azienda: ${company}`,
      `Bando: ${a.title} · versione ${source.version}${
        source.call.owner?.name ? ` · pubblicato da ${source.call.owner.name}` : ''
      }`,
      `Fonte del bando: ${source.sourceFileName ?? source.sourceUrl ?? 'non indicata'}${
        source.sourceSha256 ? ` · SHA-256 ${source.sourceSha256}` : ''
      }`,
      `Stato della domanda: ${a.stateLabel}`,
      `Spese: ${x.expenses.filter((e) => !e.cancelled).length} · ammissibili ${euro(x.summary.eligible)} · contributo stimato sulle spese ${
        x.summary.estimatedGrant === null ? 'non calcolabile' : euro(x.summary.estimatedGrant)
      } (una stima, non l’importo che liquiderà l’ente)`,
      `Controlli: ${x.summary.counts.OK} ok · ${x.summary.counts.WARNING} attenzione · ${x.summary.counts.TO_VERIFY} da verificare`,
      `Creato il ${createdAt} da ${who}`,
      ...(draft
        ? [
            'BOZZA: la domanda non è ancora rendicontata. Questo dossier serve a preparare la rendicontazione.',
          ]
        : []),
      'Estratto di SinfonIA: riporta quello che è registrato in SinfonIA al momento della creazione. Non è un attestato e non sostituisce i documenti e le procedure dell’ente: SinfonIA non invia la rendicontazione.',
      'L’impronta SHA-256 di questo file e del pacchetto ZIP restano registrate in SinfonIA: «Verifica un file» nella pagina della domanda dice se un file è uno di questi, senza modifiche.',
    ],
    footer: `${title} – creato il ${createdAt} – estratto di SinfonIA`,
    sections: sectionsOf(
      a,
      x,
      docs,
      new Map(
        raw.expenses.map((e) => [
          e.id,
          { invoice: e.invoiceDocumentId, payment: e.paymentDocumentId },
        ]),
      ),
      {
        receipt: raw.receiptDocumentId,
        outcome: raw.outcomeDocumentId,
        report: raw.reportDocumentId,
      },
    ),
  });
  const pdfSha256 = createHash('sha256').update(pdf).digest('hex');
  const base = tableFileName(
    `${draft ? 'Bozza ' : ''}Rendicontazione ${a.title} ${company} ${now.toISOString().slice(0, 10)}`,
    'pdf',
  )
    .slice(0, -'.pdf'.length)
    .slice(0, 180);
  const pdfName = `${base}.pdf`;

  const entries: ZipEntry[] = [{ name: pdfName, content: pdf }];
  const documents: Array<{
    ref: string;
    title: string;
    citedIn: string[];
    version: number | null;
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
        version: null,
        fileName: null,
        sha256: null,
        path: null,
      });
      continue;
    }
    const content = await storage.read(actor.orgId, d.file.storagePath);
    // The file must be the one recorded: a changed or damaged copy never leaves.
    if (createHash('sha256').update(content).digest('hex') !== d.file.contentHash) {
      throw new CallError(
        `Il file del documento ${d.ref} non corrisponde all’impronta registrata: il dossier non è stato creato`,
        409,
        'REPORT_FILE_CHANGED',
      );
    }
    const path = `documenti/${d.ref} ${safeName(d.file.fileName)}`;
    entries.push({ name: path, content });
    documents.push({
      ref: d.ref,
      title: d.title,
      citedIn: [...d.where],
      version: d.file.version,
      fileName: d.file.fileName,
      sha256: d.file.contentHash,
      path,
    });
  }
  const manifest = {
    kind: 'SinfonIA – dossier di rendicontazione',
    draft,
    company,
    call: { title: a.title, version: source.version, sourceSha256: source.sourceSha256 },
    application: {
      id: a.id,
      state: a.state,
      submittedOn: a.submittedOn,
      protocolNumber: a.protocolNumber,
      reportedOn: a.reportedOn,
    },
    budgetSha256: a.budget.frozen?.sha256 ?? null,
    createdAt: now.toISOString(),
    preparedBy: who,
    pdf: { path: pdfName, sha256: pdfSha256 },
    documents,
    reservedDocuments: docs.reserved,
  };
  const index = [
    `${draft ? 'BOZZA – ' : ''}Dossier di rendicontazione – ${a.title} – ${company}`,
    `Creato il ${createdAt} da ${who}`,
    '',
    `${pdfName}`,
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
  entries.push(
    { name: 'manifest.json', content: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
    { name: 'INDICE.txt', content: Buffer.from(index, 'utf8') },
  );
  const content = zip(entries, now);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const fileName = `${base}.zip`;

  await withTransaction(db, async (tx) => {
    const filters = { applicationId, draft };
    await tx.registerExport.createMany({
      data: [
        {
          orgId: actor.orgId,
          feature: GRANT_REPORT_PDF_FEATURE,
          format: 'pdf',
          fileName: pdfName,
          sha256: pdfSha256,
          rows: x.expenses.length,
          filters,
          createdBy: actor.userId,
        },
        {
          orgId: actor.orgId,
          feature: GRANT_REPORT_ZIP_FEATURE,
          format: 'zip',
          fileName,
          sha256,
          rows: withFile.length,
          filters,
          createdBy: actor.userId,
        },
      ],
    });
    await event(tx, actor, applicationId, 'REPORT', {
      note: `${draft ? 'Bozza del dossier' : 'Dossier'} creato · SHA-256 del PDF ${pdfSha256.slice(0, 12)}…`,
    });
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'GRANT_REPORT_EXPORTED',
      payload: {
        applicationId,
        fileName,
        sha256,
        pdfSha256,
        draft,
        files: withFile.length,
        ...(actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {}),
      },
    });
  });
  return { fileName, content, sha256, pdfSha256, draft };
}

export type ReportExportRow = {
  id: string;
  fileName: string;
  format: string;
  sha256: string;
  draft: boolean;
  createdAt: string;
  by: string | null;
};

const ofApplication = (orgId: string, applicationId: string) => ({
  orgId,
  feature: { in: [GRANT_REPORT_PDF_FEATURE, GRANT_REPORT_ZIP_FEATURE] },
  filters: { path: ['applicationId'], equals: applicationId },
});

async function applicationExists(db: PrismaLike, orgId: string, id: string) {
  await requireGrants(db, orgId);
  const found = await db.grantApplication.findFirst({ where: { id, orgId }, select: { id: true } });
  if (!found) throw new CallError('Domanda non trovata', 404, 'APPLICATION_NOT_FOUND');
}

/** The dossiers created for an application, newest first (people only for the company). */
export async function listReportExports(
  db: PrismaLike,
  orgId: string,
  applicationId: string,
  options: { people: boolean },
): Promise<ReportExportRow[]> {
  await applicationExists(db, orgId, applicationId);
  const rows = await db.registerExport.findMany({
    where: ofApplication(orgId, applicationId),
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const users =
    options.people && ids.length > 0
      ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })
      : [];
  const who = new Map(users.map((u) => [u.id, personLabel(u)]));
  return rows.map((r) => ({
    id: r.id,
    fileName: r.fileName,
    format: r.format,
    sha256: r.sha256,
    draft: Boolean((r.filters as { draft?: unknown } | null)?.draft),
    createdAt: r.createdAt.toISOString(),
    by: r.createdBy ? (who.get(r.createdBy) ?? null) : null,
  }));
}

/** Whether a file is one of the dossiers (PDF or ZIP) of the application: the same SHA-256. */
export async function verifyReportFile(
  db: PrismaLike,
  orgId: string,
  applicationId: string,
  content: Buffer,
): Promise<{ sha256: string; match: { fileName: string; createdAt: string } | null }> {
  await applicationExists(db, orgId, applicationId);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const found = await db.registerExport.findFirst({
    where: { ...ofApplication(orgId, applicationId), sha256 },
    orderBy: { createdAt: 'asc' },
  });
  return {
    sha256,
    match: found ? { fileName: found.fileName, createdAt: found.createdAt.toISOString() } : null,
  };
}
