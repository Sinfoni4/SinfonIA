import { createHash } from 'node:crypto';

import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { sectionsPdf, tableFileName, type PdfSection } from '../../shared/table-file.js';
import { FeatureDisabledError, featureEnabled } from '../features/features.js';
import { documentWhere } from '../land/land-tenure.js';
import { personLabel } from '../sector/sector-records.service.js';

import {
  listCases,
  PAC_ANOMALY_KIND_LABELS,
  PAC_ANOMALY_SEVERITY_LABELS,
  PAC_ANOMALY_STATE_LABELS,
  PAC_EVIDENCE_QUALITY_LABELS,
  type CaseView,
  type DocumentRef,
  type EvidenceView,
} from './pac-anomaly.service.js';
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
import type { PhotoFlag } from '../documents/photo-check.js';

/**
 * Fase 5D-2B: the dossier of a CAP campaign, a PDF of what SinfonIA holds about it (interventions
 * and surfaces, the checklist with answers and evidence, verifications, controls, non-conformities
 * and corrective actions, the history, the documents with the SHA-256 of their file). An extract,
 * never a statement of compliance. Every dossier is recorded with its SHA-256 (register_export,
 * feature «pac_dossier»), so a file can be checked later.
 */

export const PAC_DOSSIER_FEATURE = 'pac_dossier';
/** Fase 5F-2B: the PDF of an anomaly case, recorded the same way. */
export const PAC_CASE_FEATURE = 'pac_case';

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

  // Fase 5F-2B: the anomaly cases, the closed ones too, and their evidence.
  const anomalies = await listCases(db, actor.orgId, campaignId, {
    userId: actor.userId,
    orgId: actor.actorOrgId ?? actor.orgId,
    reach: actor.reach,
    people: !actor.actorOrgId,
  });
  sections.push(...anomalySections(anomalies.cases, cited));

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
  const listed = await citedDocuments(db, actor.orgId, cited, 'il dossier');
  sections.push(listed.section);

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
  return {
    fileName,
    mimeType: 'application/pdf',
    content,
    sha256,
    rows,
    documents: listed.documents,
    reserved: cited.reservedCount,
    year: campaign.year,
    companyName: tenant.name,
  };
}

/** The documents cited, with the SHA-256 of the file of their current version. */
async function citedDocuments(
  db: PrismaLike,
  orgId: string,
  cited: Citations,
  what: 'il dossier' | 'il PDF',
): Promise<{ section: PdfSection; documents: DossierDocument[] }> {
  const visible = cited.visible;
  const ids = visible.map((v) => v.doc.documentId);
  const [files, current] = await Promise.all([
    db.companyDocumentVersion.findMany({
      where: { orgId, documentId: { in: ids } },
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
    }),
    db.companyDocument.findMany({
      where: { orgId, id: { in: ids } },
      select: { id: true, currentVersion: true },
    }),
  ]);
  const versionOf = new Map(current.map((d) => [d.id, d.currentVersion]));
  const fileOf = new Map(
    files.filter((f) => versionOf.get(f.documentId) === f.version).map((f) => [f.documentId, f]),
  );
  const section: PdfSection = {
    heading: 'Documenti citati',
    note: [
      'L’impronta SHA-256 è quella del file della versione attuale di ogni documento dell’archivio: ricalcolata su una copia del file, dice se è lo stesso file.',
      cited.reservedCount === 1
        ? `È citato anche un documento riservato, che chi ha creato ${what} non può vedere: non ne sono riportati né il titolo né l’impronta.`
        : cited.reservedCount > 1
          ? `Sono citati anche ${cited.reservedCount} documenti riservati, che chi ha creato ${what} non può vedere: non ne sono riportati né il titolo né l’impronta.`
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
  };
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
  return { section, documents };
}

// --- Fase 5F-2B: anomaly cases in the dossier and in their own PDF -------------------------------

const PHOTO_FLAG_TEXT: Record<PhotoFlag, string> = {
  NO_METADATA: 'senza metadati',
  NO_POSITION: 'senza posizione',
  EDITED: 'modificata con un programma',
  TAKEN_AFTER_UPLOAD: 'data di scatto dopo il caricamento',
  FAR_FROM_PLOT: 'lontana dagli appezzamenti dell’anomalia',
};

const asCited = (d: DocumentRef): CitedDocument => ({
  documentId: d.id,
  title: d.title,
  verification: d.verification,
  archived: d.archived,
});

/** «Segnalazione AMS da app AGEA». */
const caseTitle = (c: CaseView) => `${c.kindLabel} da ${c.source}`;

/** What the metadata of a photo tell, in a few words. */
function photoText(e: EvidenceView): string {
  if (!e.photo) return '';
  const flags = e.photo.flags.map((f) => PHOTO_FLAG_TEXT[f]);
  return [
    flags.length > 0 ? `foto: ${flags.join(', ')}` : 'foto senza avvisi',
    e.photo.nearestPlot ? `a ${e.photo.nearestPlot.distance} m da ${e.photo.nearestPlot.name}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The position, only when confirmed as evidence (and the document is visible). */
function positionText(e: EvidenceView): string {
  if (!e.position) return '';
  const p = e.position;
  return [
    `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`,
    p.accuracy !== null ? `± ${p.accuracy} m` : '',
    p.altitude !== null ? `altitudine ${p.altitude} m` : '',
    `versione ${p.version} del file`,
    `confermata il ${italianDateTime(p.confirmedAt)}${p.confirmedBy ? ` da ${p.confirmedBy}` : ''}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function dueText(c: CaseView, cited: Citations, where: string): string {
  if (!c.due) return '';
  return [
    `${italianDate(c.due.date)} (${c.due.certainty === 'CONFIRMED' ? 'confermata' : 'da verificare'})`,
    c.overdue ? 'scaduta' : '',
    c.due.source ?? '',
    c.due.document ? cited.cite(asCited(c.due.document), where) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

function outcomeText(c: CaseView, cited: Citations, where: string): string {
  if (!c.outcome) return '';
  return [
    c.outcome,
    c.outcomeDocument ? cited.cite(asCited(c.outcomeDocument), where) : '',
    c.closedAt ? `chiusa il ${italianDateTime(c.closedAt)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The cases of a campaign as two tables: the cases, and their evidence. */
function anomalySections(cases: CaseView[], cited: Citations): PdfSection[] {
  const ordered = [...cases].sort(
    (a, b) =>
      a.receivedOn.localeCompare(b.receivedOn) ||
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  const name = (k: number) => `A${k + 1}`;
  const whereOf = (c: CaseView, k: number) =>
    `anomalia ${name(k)} (${c.kindLabel} del ${italianDate(c.receivedOn)})`;
  return [
    {
      heading: 'Anomalie',
      note: 'Segnalazioni del monitoraggio (AMS), controlli e altre anomalie, anche chiuse. Le scadenze sono scritte da una persona: «confermata» vuol dire collegata al documento ufficiale.',
      rows: [
        [
          'N.',
          'Anomalia',
          'Ricevuta',
          'Gravità',
          'Stato',
          'Appezzamenti e particelle',
          'Scadenza',
          'Esito',
        ],
        ...ordered.map((c, k) => [
          name(k),
          `${caseTitle(c)}${c.byDelegation ? ' (aperta tramite delega)' : ''}`,
          italianDate(c.receivedOn),
          c.severityLabel,
          c.stateLabel,
          [...c.plots.map((p) => p.name), ...c.parcels.map((p) => p.label)].join('; '),
          dueText(c, cited, `scadenza dell’${whereOf(c, k)}`),
          outcomeText(c, cited, `esito dell’${whereOf(c, k)}`),
        ]),
      ],
    },
    {
      heading: 'Prove delle anomalie',
      note: 'Le coordinate ci sono solo per le foto di cui una persona ha confermato «uso la posizione come prova», e solo se chi ha creato il file vede il documento.',
      rows: [
        ['Anomalia', 'Documento', 'Valutazione', 'Foto', 'Posizione usata come prova'],
        ...ordered.flatMap((c, k) =>
          c.evidence.map((e) => [
            name(k),
            `${cited.cite(asCited(e.document), `prova dell’${whereOf(c, k)}`)}${
              e.fromAnswer ? ' (dalla risposta a una richiesta)' : ''
            }`,
            `${e.qualityLabel}${e.qualityNote ? `: ${e.qualityNote}` : ''}`,
            photoText(e),
            positionText(e),
          ]),
        ),
      ],
    },
  ];
}

const CASE_EVENT_LABELS: Record<string, string> = {
  OPENED: 'Aperta',
  DEADLINE: 'Scadenza',
  SEVERITY: 'Gravità',
  CHANGED: 'Dati cambiati',
  STATE: 'Cambio di stato',
  REQUESTED: 'Prove richieste',
  EVIDENCE_ADDED: 'Prova aggiunta',
  EVIDENCE_REMOVED: 'Prova tolta',
  ASSESSED: 'Prova valutata',
  POSITION_CONFIRMED: 'Posizione usata come prova',
  POSITION_WITHDRAWN: 'Posizione non più usata come prova',
  CLOSED: 'Chiusa',
  REOPENED: 'Riaperta',
};

const CASE_VALUE_LABELS: Record<string, string> = {
  ...PAC_ANOMALY_KIND_LABELS,
  ...PAC_ANOMALY_SEVERITY_LABELS,
  ...PAC_ANOMALY_STATE_LABELS,
  ...PAC_EVIDENCE_QUALITY_LABELS,
};

const CASE_FIELD_LABELS: Record<string, string> = {
  kind: 'tipo',
  source: 'fonte',
  description: 'descrizione',
  receivedOn: 'data di ricezione',
  assignee: 'chi lo segue',
  plots: 'appezzamenti',
  parcels: 'particelle',
};

const DOCUMENT_VALUE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(@(\d+))?$/;

/** The PDF of one anomaly case, recorded with its SHA-256 like the dossiers. */
export async function createCasePdf(
  db: PrismaLike,
  actor: Actor & { reach: PacReach },
  caseId: string,
  now = new Date(),
): Promise<{ fileName: string; mimeType: string; content: Buffer; sha256: string }> {
  const tenant = await db.tenant.findUnique({
    where: { id: actor.orgId },
    select: { name: true, disabledFeatures: true },
  });
  if (!tenant) throw new NotFoundError('Organization not found');
  if (!featureEnabled(tenant.disabledFeatures, 'exports')) {
    throw new FeatureDisabledError('exports', 'pac_campaign.read');
  }
  const found = await db.pacAnomalyCase.findFirst({
    where: { id: caseId, orgId: actor.orgId },
    select: { campaignId: true, campaign: { select: { year: true } } },
  });
  if (!found) throw new NotFoundError('Case not found');
  const view = await listCases(db, actor.orgId, found.campaignId, {
    userId: actor.userId,
    orgId: actor.actorOrgId ?? actor.orgId,
    reach: actor.reach,
    people: !actor.actorOrgId,
    caseId,
  });
  const c = view.cases[0];
  if (!c) throw new NotFoundError('Case not found');
  const [author, delegate] = await Promise.all([
    db.user.findUnique({ where: { id: actor.userId }, select: { id: true, email: true } }),
    actor.actorOrgId
      ? db.tenant.findUnique({ where: { id: actor.actorOrgId }, select: { name: true } })
      : Promise.resolve(null),
  ]);

  const cited = new Citations();
  const sections: PdfSection[] = [];
  sections.push({
    heading: 'L’anomalia',
    rows: [
      ['Campo', 'Valore'],
      ['Tipo', c.kindLabel],
      ['Da dove arriva', c.source],
      ['Ricevuta il', italianDate(c.receivedOn)],
      ['Descrizione', c.description],
      ['Gravità', c.severityLabel],
      ['Stato', c.stateLabel],
      ['Appezzamenti', c.plots.map((p) => p.name).join('; ')],
      ['Particelle', c.parcels.map((p) => p.label).join('; ')],
      ...(c.assignee ? [['Chi la segue', c.assignee.label]] : []),
      [
        'Aperta',
        `il ${italianDateTime(c.createdAt)}${c.openedBy ? ` da ${c.openedBy}` : ''}${
          c.byDelegation ? ' (tramite la delega)' : ''
        }`,
      ],
      ['Scadenza', dueText(c, cited, 'scadenza') || 'nessuna'],
      ['Esito', outcomeText(c, cited, 'esito') || 'non ancora chiusa'],
    ],
  });
  sections.push({
    heading: 'Prove',
    note: 'Le coordinate ci sono solo per le foto di cui una persona ha confermato «uso la posizione come prova», e solo se chi ha creato il PDF vede il documento.',
    rows: [
      ['Documento', 'Valutazione', 'Foto', 'Posizione usata come prova', 'Aggiunta il'],
      ...c.evidence.map((e) => [
        `${cited.cite(asCited(e.document), 'prova')}${e.fromAnswer ? ' (dalla risposta a una richiesta)' : ''}`,
        `${e.qualityLabel}${e.qualityNote ? `: ${e.qualityNote}` : ''}`,
        photoText(e),
        positionText(e),
        italianDateTime(e.createdAt),
      ]),
    ],
  });
  sections.push({
    heading: 'Richieste di prove',
    rows: [
      ['Richiesta', 'Aperta il', 'Stato', 'Risposte'],
      ...c.requests.map((r) => [
        r.message,
        italianDateTime(r.createdAt),
        r.state === 'OPEN' ? 'Senza risposta' : r.state === 'ANSWERED' ? 'Risposta data' : 'Chiusa',
        r.answers
          .map((a) =>
            [
              italianDateTime(a.createdAt),
              a.document ? cited.cite(asCited(a.document), 'risposta a una richiesta') : '',
              a.note ? `«${a.note}»` : '',
            ]
              .filter(Boolean)
              .join(' · '),
          )
          .join('; '),
      ]),
    ],
  });
  // Documents in the history, by what the dossier already cites (never a reserved title).
  const docOf = new Map(c.evidence.map((e) => [e.document.id, e.document]));
  const valueText = (kind: string, v: string | null) => {
    if (!v) return '';
    if (kind === 'CHANGED') {
      return v
        .split(',')
        .map((f) => CASE_FIELD_LABELS[f] ?? f)
        .join(', ');
    }
    const doc = DOCUMENT_VALUE.exec(v);
    if (doc) {
      const known = docOf.get(doc[1]);
      const label = known?.title ? cited.cite(asCited(known), 'storico') : 'un documento';
      return doc[3] ? `${label}, versione ${doc[3]}` : label;
    }
    return CASE_VALUE_LABELS[v] ?? withItalianDates(v);
  };
  sections.push({
    heading: 'Storico',
    note: 'Lo storico di un’anomalia non si cambia né si cancella.',
    rows: [
      ['Quando', 'Chi', 'Cosa', 'Da', 'A', 'Nota'],
      ...c.history.map((h) => [
        italianDateTime(h.at),
        h.by ?? (h.byDelegation ? 'tramite la delega' : ''),
        CASE_EVENT_LABELS[h.kind] ?? h.kind,
        valueText(h.kind, h.from),
        valueText(h.kind, h.to),
        withItalianDates(h.note),
      ]),
    ],
  });
  const listed = await citedDocuments(db, actor.orgId, cited, 'il PDF');
  sections.push(listed.section);

  const rows = sections.reduce((sum, x) => sum + Math.max(0, x.rows.length - 1), 0);
  const createdAt = italianDateTime(now);
  const who = `${author ? personLabel(author) : 'una persona'}${
    delegate ? ` tramite la delega a ${delegate.name}` : ''
  }`;
  const year = found.campaign.year;
  const title = `Anomalia PAC ${year} – ${tenant.name}`;
  const content = await sectionsPdf({
    title,
    cover: [
      `Azienda: ${tenant.name}`,
      `Campagna PAC ${year}`,
      `Anomalia: ${caseTitle(c)}, ricevuta il ${italianDate(c.receivedOn)} · Stato: ${c.stateLabel}`,
      `Creato il ${createdAt} da ${who}`,
      'Estratto di SinfonIA: riporta quello che è registrato in SinfonIA al momento della creazione. Non è un attestato di conformità e non sostituisce i documenti ufficiali dell’organismo pagatore.',
      'L’impronta SHA-256 di questo file resta registrata in SinfonIA: «Verifica un file» nella pagina della campagna dice se un file è questo PDF, senza modifiche.',
    ],
    footer: `${title} – creato il ${createdAt} – estratto di SinfonIA, non è un attestato di conformità`,
    sections,
  });
  const sha256 = createHash('sha256').update(content).digest('hex');
  const fileName = tableFileName(
    `Anomalia PAC ${year} ${c.kindLabel} ${now.toISOString().slice(0, 10)}`,
    'pdf',
  ).slice(0, 200);
  await db.registerExport.create({
    data: {
      orgId: actor.orgId,
      feature: PAC_CASE_FEATURE,
      format: 'pdf',
      fileName,
      sha256,
      rows,
      filters: { campaignId: found.campaignId, caseId, year },
      createdBy: actor.userId,
    },
  });
  await new AuditService(db).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType: 'PAC_CASE_EXPORTED',
    payload: {
      campaignId: found.campaignId,
      caseId,
      rows,
      sha256,
      ...(actor.actorOrgId ? { byDelegation: true } : {}),
    },
  });
  return { fileName, mimeType: 'application/pdf', content, sha256 };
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

/** Whether a file is one of the dossiers, or of the PDFs of its anomalies (same SHA-256). */
export async function verifyDossier(
  db: PrismaLike,
  orgId: string,
  campaignId: string,
  content: Buffer,
): Promise<{ sha256: string; match: { fileName: string; createdAt: string } | null }> {
  await campaignOf(db, orgId, campaignId);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const found = await db.registerExport.findFirst({
    where: {
      ...ofCampaign(orgId, campaignId),
      feature: { in: [PAC_DOSSIER_FEATURE, PAC_CASE_FEATURE] },
      sha256,
    },
    orderBy: { createdAt: 'asc' },
  });
  return {
    sha256,
    match: found ? { fileName: found.fileName, createdAt: found.createdAt.toISOString() } : null,
  };
}
