import { createHash } from 'node:crypto';

import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { sectionsPdf, tableFileName, type PdfSection } from '../../shared/table-file.js';
import { FeatureDisabledError, featureEnabled } from '../features/features.js';
import { documentWhere } from '../land/land-tenure.js';
import { personLabel } from '../sector/sector-records.service.js';

import {
  getCampaign,
  PAC_STATE_LABELS,
  type Actor,
  type PacReach,
} from './pac-campaign.service.js';
import { getChecklist, PAC_CHECKLIST_STATUS_LABELS } from './pac-checklist.service.js';
import {
  getControls,
  PAC_CHECK_OUTCOME_LABELS,
  PAC_INSPECTION_OUTCOME_LABELS,
  PAC_NONCONFORMITY_STATE_LABELS,
} from './pac-controls.service.js';
import { PacError } from './pac-interventions.js';
import { PAC_OUTCOME_LABELS } from './pac-rule-engine.js';

import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase 5D-2B: the dossier of a CAP campaign, a PDF of what SinfonIA holds about it (interventions
 * and surfaces, the checklist with answers and evidence, verifications, controls, non-conformities
 * and corrective actions, the history, the documents with the SHA-256 of their file). An extract,
 * never a statement of compliance. Every dossier is recorded with its SHA-256 (register_export,
 * feature «pac_dossier»), so a file can be checked later.
 */

export const PAC_DOSSIER_FEATURE = 'pac_dossier';

/** Most rows of all the tables of a dossier. */
export const PAC_DOSSIER_MAX_ROWS = 5000;

/** Fase 5E-1: a document the dossier cites, with the file of its current version. */
export type DossierDocument = {
  /** D1, D2… as in the dossier. */
  ref: string;
  documentId: string;
  title: string;
  verification: 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
  archived: boolean;
  citedIn: string[];
  file: {
    version: number;
    fileName: string;
    mimeType: string;
    fileSize: number;
    sha256: string;
    storagePath: string;
    uploadedBy: string | null;
    uploadedAt: Date;
  } | null;
};

export type DossierFile = {
  fileName: string;
  mimeType: string;
  content: Buffer;
  sha256: string;
  rows: number;
  /** Fase 5E-1: the documents it cites that the person may see, and how many it cites reserved. */
  documents: DossierDocument[];
  reserved: number;
  year: number;
  companyName: string;
};

export type DossierRow = {
  id: string;
  fileName: string;
  sha256: string;
  rows: number;
  createdAt: string;
  by: string | null;
};

const italianDate = (iso: string | null | undefined) =>
  iso ? iso.slice(0, 10).split('-').reverse().join('/') : '';

/** Date and time in Italy, as `04/12/2026 12:05`. */
function italianDateTime(d: Date | string): string {
  const [day, time] = new Date(d)
    .toLocaleString('sv-SE', { timeZone: 'Europe/Rome', hour12: false })
    .split(' ');
  return `${italianDate(day)} ${time.slice(0, 5)}`;
}

/** Square metres as hectares, with four decimals (as in the CAP applications). */
function hectares(m2: number): string {
  return `${(m2 / 10_000).toLocaleString('it-IT', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  })} ha`;
}

const VERIFICATION_LABELS = {
  TO_REVIEW: 'Da verificare',
  VERIFIED: 'Verificato',
  REJECTED: 'Respinto',
} as const;

/** What a step of the history of the checklist is, in Italian. */
const EVENT_LABELS: Record<string, string> = {
  ADDED: 'Entra nella checklist',
  CHANGED: 'Esito ricalcolato',
  REMOVED: 'Esce dalla checklist',
  DECIDED: 'Decisione di una persona',
  STATUS: 'Cambio di stato',
  EVIDENCE_LINKED: 'Documento collegato',
  EVIDENCE_UNLINKED: 'Documento tolto',
  NOTIFIED: 'Avviso del cambio delle regole',
  ANSWERED: 'Risposta a una domanda',
  CHECKED: 'Verifica registrata',
  CHECK_CANCELLED: 'Verifica annullata',
  INSPECTION_ADDED: 'Controllo registrato',
  INSPECTION_CHANGED: 'Controllo aggiornato',
  NC_OPENED: 'Non conformità aperta',
  NC_RESOLVED: 'Non conformità risolta',
  NC_CLOSED: 'Non conformità chiusa senza azione',
  NC_REOPENED: 'Non conformità riaperta',
  ACTION_ADDED: 'Azione correttiva aggiunta',
  ACTION_CHANGED: 'Azione correttiva cambiata',
  ACTION_DONE: 'Azione correttiva fatta',
  RECORD_DOCUMENT_LINKED: 'Documento collegato',
  RECORD_DOCUMENT_UNLINKED: 'Documento tolto',
};

const VALUE_LABELS: Record<string, string> = {
  ...PAC_OUTCOME_LABELS,
  ...PAC_CHECKLIST_STATUS_LABELS,
  ...PAC_INSPECTION_OUTCOME_LABELS,
  ...PAC_CHECK_OUTCOME_LABELS,
  ...PAC_NONCONFORMITY_STATE_LABELS,
};
/** A text with its ISO dates (2026-11-28) written as in Italy (28/11/2026). */
const withItalianDates = (text: string | null) =>
  (text ?? '').replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3/$2/$1');
const valueOf = (v: string | null) => (v ? (VALUE_LABELS[v] ?? withItalianDates(v)) : '');

type CitedDocument = {
  documentId: string;
  title: string | null;
  verification: 'TO_REVIEW' | 'VERIFIED' | 'REJECTED';
  archived: boolean;
};

/** The documents cited by the dossier, numbered D1, D2… in the order they first appear. */
class Citations {
  private readonly seen = new Map<string, { n: number; doc: CitedDocument; where: Set<string> }>();
  private readonly reserved = new Map<string, Set<string>>();

  cite(doc: CitedDocument, where: string): string {
    if (doc.title === null) {
      const at = this.reserved.get(doc.documentId) ?? new Set<string>();
      at.add(where);
      this.reserved.set(doc.documentId, at);
      return 'documento riservato';
    }
    let entry = this.seen.get(doc.documentId);
    if (!entry) {
      entry = { n: this.seen.size + 1, doc, where: new Set() };
      this.seen.set(doc.documentId, entry);
    }
    entry.where.add(where);
    return `D${entry.n} ${doc.title}`;
  }

  list(docs: CitedDocument[], where: string): string {
    return docs.map((d) => this.cite(d, where)).join('; ');
  }

  get visible() {
    return [...this.seen.values()];
  }

  get reservedCount() {
    return this.reserved.size;
  }
}

/** The dossier of a campaign as a PDF, recorded with its SHA-256. */
export async function createDossier(
  db: PrismaLike,
  actor: Actor & { reach: PacReach },
  campaignId: string,
  now = new Date(),
): Promise<DossierFile> {
  const tenant = await db.tenant.findUnique({
    where: { id: actor.orgId },
    select: { name: true, disabledFeatures: true },
  });
  if (!tenant) throw new NotFoundError('Organization not found');
  if (!featureEnabled(tenant.disabledFeatures, 'exports')) {
    throw new FeatureDisabledError('exports', 'pac_campaign.read');
  }
  const campaign = await getCampaign(db, actor.orgId, campaignId, actor.reach);
  const checklist = await getChecklist(db, actor.orgId, campaignId, actor.reach);
  const controls = await getControls(db, actor.orgId, campaignId, actor.reach, { people: false });
  const author = await db.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, email: true },
  });
  const delegate = actor.actorOrgId
    ? await db.tenant.findUnique({ where: { id: actor.actorOrgId }, select: { name: true } })
    : null;

  const cited = new Citations();
  const sections: PdfSection[] = [];

  // Interventions and surfaces.
  sections.push({
    heading: 'Interventi e superfici',
    note: `Superficie richiesta in tutto: ${hectares(campaign.area)}.`,
    rows: [
      ['Codice', 'Intervento', 'Stato della richiesta', 'Catalogo', 'Superficie', 'Appezzamenti'],
      ...campaign.lines.map((l) => [
        l.code,
        l.name,
        l.statusLabel,
        l.own ? 'Voce dell’azienda' : l.verified ? 'Verificato' : 'Da verificare',
        hectares(l.area),
        l.surfaces
          .map((s) => `${s.plotName}${s.crop ? ` (${s.crop})` : ''}: ${hectares(s.area)}`)
          .join('; '),
      ]),
    ],
  });

  // What keeps the campaign from «pronta».
  if (checklist.blocking.length > 0) {
    sections.push({
      heading: 'Cosa blocca «pronta»',
      note: 'Evidenze critiche senza un documento verificato.',
      rows: [
        ['Voce', 'Evidenze critiche mancanti'],
        ...checklist.blocking.map((b) => [`${b.ruleCode} · ${b.title}`, b.evidence.join('; ')]),
      ],
    });
  }

  // The checklist, by scope, in the order of the page.
  const scopes = [...new Set(checklist.items.map((i) => i.scopeLabel))];
  for (const scope of scopes) {
    const items = checklist.items.filter((i) => i.scopeLabel === scope);
    sections.push({
      heading: `Adempimenti – ${scope}`,
      rows: [
        ['Voce', 'Esito', 'Stato', 'Scadenza', 'Verifica periodica', 'Risposte', 'Evidenze'],
        ...items.map((i) => {
          const where = i.ruleCode;
          return [
            `${i.ruleCode} v${i.ruleVersion} · ${i.title}${i.reference ? ` (${i.reference})` : ''}${
              i.removed ? ' – uscita dalla checklist' : ''
            }`,
            [
              i.effectiveLabel,
              i.decision
                ? `decisione di ${i.decision.by ?? 'una persona'}${i.decision.reason ? `: ${i.decision.reason}` : ''}`
                : '',
              i.missing.length > 0 ? `mancano: ${i.missing.join(', ')}` : '',
            ]
              .filter(Boolean)
              .join(' · '),
            [i.statusLabel, i.statusReason ?? ''].filter(Boolean).join(': '),
            i.deadline
              ? `${i.deadline.text} ${italianDate(i.deadline.date)}${
                  i.deadline.certainty === 'TO_VERIFY' ? ' (da verificare)' : ''
                }`
              : '',
            i.review
              ? [
                  `ogni ${i.review.everyMonths} ${i.review.everyMonths === 1 ? 'mese' : 'mesi'} (interna)`,
                  i.review.last
                    ? `ultima ${italianDate(i.review.last.date)}, ${valueOf(i.review.last.outcome).toLowerCase()}`
                    : '',
                  i.review.next ? `prossima entro ${italianDate(i.review.next)}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')
              : '',
            i.questions
              .filter((q) => q.shown)
              .map((q) => `${q.text} ${q.answerText ?? 'senza risposta'}`)
              .join('; '),
            i.evidence
              .map(
                (e) =>
                  `${e.label}${e.critical ? ' (critica)' : ''}: ${
                    e.documents.length > 0 ? cited.list(e.documents, where) : 'manca'
                  }`,
              )
              .join('; '),
          ];
        }),
      ],
    });
  }

  // Verifications of the items (the cancelled ones too).
  sections.push({
    heading: 'Verifiche',
    note: 'Le verifiche non si cambiano né si cancellano: quelle annullate restano, con il motivo.',
    rows: [
      ['Data', 'Voce', 'Esito', 'Note', 'Chi', 'Annullata', 'Documenti'],
      ...controls.checks.map((c) => [
        italianDate(c.checkedOn),
        c.ruleCode,
        c.outcomeLabel,
        c.notes ?? '',
        `${c.by ?? ''}${c.byDelegation ? ' (tramite delega)' : ''}`,
        c.cancelled ? `il ${italianDate(c.cancelled.at)}: ${c.cancelled.reason}` : '',
        cited.list(c.documents, `verifica ${c.ruleCode}`),
      ]),
    ],
  });

  // Controls of the paying agency or of other bodies.
  sections.push({
    heading: 'Controlli',
    rows: [
      ['Data', 'Ente', 'Tipo', 'Esito', 'Voci controllate', 'Note', 'Documenti'],
      ...controls.inspections.map((x) => [
        italianDate(x.inspectedOn),
        x.body,
        x.kindLabel,
        x.outcomeLabel,
        x.items.map((i) => i.ruleCode).join(', '),
        x.notes ?? '',
        cited.list(x.documents, `controllo del ${italianDate(x.inspectedOn)}`),
      ]),
    ],
  });

  // Non-conformities and their corrective actions.
  const ncName = (k: number) => `NC${k + 1}`;
  sections.push({
    heading: 'Non conformità',
    rows: [
      ['N.', 'Voce', 'Descrizione', 'Origine', 'Stato', 'Aperta', 'Esito'],
      ...controls.nonconformities.map((n, k) => [
        ncName(k),
        n.ruleCode ?? 'Tutta la campagna',
        n.description,
        n.sourceLabel,
        n.stateLabel,
        `${italianDate(n.openedAt)}${n.openedBy ? ` da ${n.openedBy}` : ''}`,
        n.resolved
          ? `Risolta il ${italianDate(n.resolved.at)}${n.resolved.by ? `, verificata da ${n.resolved.by}` : ''}: ${
              n.resolved.note
            }${n.resolved.selfVerified ? ' (autoverifica)' : ''}`
          : n.closedReason
            ? `Chiusa senza azione: ${n.closedReason}`
            : '',
      ]),
    ],
  });
  sections.push({
    heading: 'Azioni correttive',
    rows: [
      ['N.', 'Azione', 'Responsabile', 'Entro il', 'Stato', 'Fatta', 'Documenti'],
      ...controls.nonconformities.flatMap((n, k) =>
        n.actions.map((a) => [
          ncName(k),
          a.description,
          a.responsible?.label ?? '',
          italianDate(a.dueDate),
          `${a.statusLabel}${a.late ? ' – in ritardo' : ''}`,
          a.doneOn
            ? `il ${italianDate(a.doneOn)}${a.doneBy ? ` da ${a.doneBy}` : ''}${a.doneNote ? `: ${a.doneNote}` : ''}`
            : '',
          cited.list(a.documents, `azione di ${ncName(k)}`),
        ]),
      ),
    ],
  });

  // History.
  sections.push({
    heading: 'Cronologia della campagna',
    rows: [
      ['Quando', 'Chi', 'Da', 'A', 'Motivo'],
      ...[...campaign.events]
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
        .map((e) => [
          italianDateTime(e.createdAt),
          `${e.changedBy ?? ''}${e.byDelegation ? ' (tramite delega)' : ''}`,
          e.fromState ? PAC_STATE_LABELS[e.fromState] : '',
          PAC_STATE_LABELS[e.toState],
          e.reason ?? '',
        ]),
    ],
  });
  sections.push({
    heading: 'Cronologia della checklist',
    rows: [
      ['Quando', 'Chi', 'Voce', 'Cosa', 'Da', 'A', 'Motivo'],
      ...[...checklist.events]
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((e) => [
          italianDateTime(e.createdAt),
          `${e.changedBy ?? ''}${e.byDelegation ? ' (tramite delega)' : ''}`,
          e.ruleCode ? `${e.ruleCode}${e.ruleVersion ? ` v${e.ruleVersion}` : ''}` : '',
          EVENT_LABELS[e.kind] ?? e.kind,
          valueOf(e.fromValue),
          valueOf(e.toValue),
          withItalianDates(e.reason),
        ]),
    ],
  });

  // The proof of the delivery is cited only when the person may see it.
  let delivery: string | null = null;
  if (campaign.delivery) {
    const where = documentWhere(actor.reach.documents);
    const doc = where
      ? await db.companyDocument.findFirst({
          where: { ...where, id: campaign.delivery.id, orgId: actor.orgId },
          select: { id: true, title: true, verification: true, archivedAt: true },
        })
      : null;
    delivery = cited.cite(
      {
        documentId: campaign.delivery.id,
        title: doc?.title ?? null,
        verification: doc?.verification ?? 'TO_REVIEW',
        archived: Boolean(doc?.archivedAt),
      },
      'prova della consegna',
    );
  }

  // The documents cited, with the SHA-256 of the file of their current version.
  const visible = cited.visible;
  const files = await db.companyDocumentVersion.findMany({
    where: { orgId: actor.orgId, documentId: { in: visible.map((v) => v.doc.documentId) } },
    select: {
      documentId: true,
      version: true,
      fileName: true,
      mimeType: true,
      fileSize: true,
      contentHash: true,
      storagePath: true,
      uploadedBy: true,
      createdAt: true,
    },
  });
  const current = await db.companyDocument.findMany({
    where: { orgId: actor.orgId, id: { in: visible.map((v) => v.doc.documentId) } },
    select: { id: true, currentVersion: true },
  });
  const versionOf = new Map(current.map((d) => [d.id, d.currentVersion]));
  const fileOf = new Map(
    files.filter((f) => versionOf.get(f.documentId) === f.version).map((f) => [f.documentId, f]),
  );
  sections.push({
    heading: 'Documenti citati',
    note: [
      'L’impronta SHA-256 è quella del file della versione attuale di ogni documento dell’archivio: ricalcolata su una copia del file, dice se è lo stesso file.',
      cited.reservedCount === 1
        ? 'È citato anche un documento riservato, che chi ha creato il dossier non può vedere: non ne sono riportati né il titolo né l’impronta.'
        : cited.reservedCount > 1
          ? `Sono citati anche ${cited.reservedCount} documenti riservati, che chi ha creato il dossier non può vedere: non ne sono riportati né il titolo né l’impronta.`
          : '',
    ]
      .filter(Boolean)
      .join(' '),
    rows: [
      ['N.', 'Documento', 'Verifica', 'Versione', 'File', 'SHA-256', 'Citato in'],
      ...visible.map(({ n, doc, where }) => {
        const file = fileOf.get(doc.documentId);
        return [
          `D${n}`,
          `${doc.title ?? ''}${doc.archived ? ' (archiviato)' : ''}`,
          VERIFICATION_LABELS[doc.verification],
          file ? String(file.version) : '',
          file?.fileName ?? '',
          file?.contentHash ?? '',
          [...where].join(', '),
        ];
      }),
    ],
  });

  const rows = sections.reduce((sum, s) => sum + Math.max(0, s.rows.length - 1), 0);
  if (rows > PAC_DOSSIER_MAX_ROWS) {
    throw new PacError(
      `Il dossier sarebbe troppo lungo (${rows} righe, al massimo ${PAC_DOSSIER_MAX_ROWS})`,
      409,
      'PAC_DOSSIER_TOO_LARGE',
    );
  }

  const createdAt = italianDateTime(now);
  const who = `${author ? personLabel(author) : 'una persona'}${
    delegate ? ` tramite la delega a ${delegate.name}` : ''
  }`;
  const title = `Dossier PAC ${campaign.year} – ${tenant.name}`;
  const content = await sectionsPdf({
    title,
    cover: [
      `Azienda: ${tenant.name}`,
      `Campagna PAC ${campaign.year} · Organismo pagatore: ${campaign.payingAgency ?? 'non indicato'}`,
      `Stato della campagna: ${campaign.stateLabel}${
        campaign.deliveredAt
          ? ` · consegnata il ${italianDate(campaign.deliveredAt.toISOString())}`
          : ''
      }`,
      ...(delivery ? [`Prova della consegna: ${delivery}`] : []),
      ...(!delivery && campaign.deliveryPackage
        ? [
            `Prova della consegna: pacchetto ricevuto da ${campaign.deliveryPackage.recipientName}${
              campaign.deliveryPackage.receivedAt
                ? ` il ${italianDateTime(campaign.deliveryPackage.receivedAt)}`
                : ''
            }`,
          ]
        : []),
      `Regole valutate il ${italianDate(checklist.evaluatedOn)} · Creato il ${createdAt} da ${who}`,
      'Estratto di SinfonIA: riporta quello che è registrato in SinfonIA al momento della creazione. Non è un attestato di conformità e non sostituisce i documenti ufficiali dell’organismo pagatore.',
      'L’impronta SHA-256 di questo file resta registrata in SinfonIA: «Verifica un file» nella pagina della campagna dice se un file è questo dossier, senza modifiche.',
    ],
    footer: `${title} – creato il ${createdAt} – estratto di SinfonIA, non è un attestato di conformità`,
    sections,
  });
  const sha256 = createHash('sha256').update(content).digest('hex');
  const fileName = tableFileName(
    `Dossier PAC ${campaign.year} ${tenant.name} ${now.toISOString().slice(0, 10)}`,
    'pdf',
  ).slice(0, 200);
  await db.registerExport.create({
    data: {
      orgId: actor.orgId,
      feature: PAC_DOSSIER_FEATURE,
      format: 'pdf',
      fileName,
      sha256,
      rows,
      filters: { campaignId, year: campaign.year },
      createdBy: actor.userId,
    },
  });
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType: 'PAC_DOSSIER_EXPORTED',
    payload: {
      campaignId,
      year: campaign.year,
      rows,
      sha256,
      ...(actor.actorOrgId ? { byDelegation: true } : {}),
    },
  });
  const documents: DossierDocument[] = visible.map(({ n, doc, where }) => {
    const file = fileOf.get(doc.documentId);
    return {
      ref: `D${n}`,
      documentId: doc.documentId,
      title: doc.title ?? '',
      verification: doc.verification,
      archived: doc.archived,
      citedIn: [...where],
      file: file
        ? {
            version: file.version,
            fileName: file.fileName,
            mimeType: file.mimeType,
            fileSize: file.fileSize,
            sha256: file.contentHash,
            storagePath: file.storagePath,
            uploadedBy: file.uploadedBy,
            uploadedAt: file.createdAt,
          }
        : null,
    };
  });
  return {
    fileName,
    mimeType: 'application/pdf',
    content,
    sha256,
    rows,
    documents,
    reserved: cited.reservedCount,
    year: campaign.year,
    companyName: tenant.name,
  };
}

async function campaignOf(db: PrismaLike, orgId: string, campaignId: string) {
  const campaign = await db.pacCampaign.findFirst({
    where: { id: campaignId, orgId },
    select: { id: true },
  });
  if (!campaign) throw new NotFoundError('Campaign not found');
}

const ofCampaign = (orgId: string, campaignId: string) => ({
  orgId,
  feature: PAC_DOSSIER_FEATURE,
  filters: { path: ['campaignId'], equals: campaignId },
});

/** The dossiers made of a campaign, newest first (who made them only for the company's own). */
export async function listDossiers(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
  options: { people: boolean },
): Promise<DossierRow[]> {
  await campaignOf(db, orgId, campaignId);
  const rows = await db.registerExport.findMany({
    where: ofCampaign(orgId, campaignId),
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
    sha256: r.sha256,
    rows: r.rows,
    createdAt: r.createdAt.toISOString(),
    by: r.createdBy ? (who.get(r.createdBy) ?? null) : null,
  }));
}

/** Whether a file is one of the dossiers of the campaign (same SHA-256). */
export async function verifyDossier(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
  content: Buffer,
): Promise<{ sha256: string; match: { fileName: string; createdAt: string } | null }> {
  await campaignOf(db, orgId, campaignId);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const found = await db.registerExport.findFirst({
    where: { ...ofCampaign(orgId, campaignId), sha256 },
    orderBy: { createdAt: 'asc' },
  });
  return {
    sha256,
    match: found ? { fileName: found.fileName, createdAt: found.createdAt.toISOString() } : null,
  };
}
