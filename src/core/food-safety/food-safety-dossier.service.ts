import { createHash } from 'node:crypto';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectionsPdf, tableFileName, type PdfSection } from '../../shared/table-file.js';
import { zip, type ZipEntry } from '../../shared/zip.js';
import { todayInRome } from '../compliance/compliance.dates.js';
import { citedDocuments, italianDateTime, safeName } from '../documents/dossier-documents.js';

import { getLot, listLots, type LotDetail } from './food-lots.service.js';
import {
  listNonConformities,
  listReadings,
  rangeOf,
  type NcView,
  type ReadingView,
} from './food-readings.service.js';
import { getRecall, listRecalls, type RecallDetail } from './food-recalls.service.js';
import {
  LOT_STATE_LABELS,
  LOT_UNIT_LABELS,
  NC_STATE_LABELS,
  POINT_FREQUENCY_LABELS,
  POINT_KIND_LABELS,
  PRODUCT_DECISION_LABELS,
  RECALL_CHANNEL_LABELS,
  RECALL_DESTINATION_LABELS,
  RECALL_KIND_LABELS,
  RECALL_STATE_LABELS,
} from './food-safety.catalog.js';
import {
  FoodSafetyError,
  listPointHistory,
  requireFoodSafety,
  type FoodSafetyActor,
} from './food-safety.service.js';

import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 7C-3b-2 (AGR-07): the dossier for an audit of a plant in a period (at most 366 days).
 * A PDF (company and plant, the plan versions, the control points and their changes, the readings
 * with their lot and photos, voided ones included, the non-conformities with their steps, the lots
 * produced with what went in and out, the withdrawals and recalls of those lots) and, in a ZIP, the
 * files of the documents cited that the person may see, a manifest with the SHA-256 of every file
 * and a readable index. Both files are recorded among the exports: «Verifica un file» recognises
 * them. Reserved documents are counted, never included; beyond 300 files the rest is listed as not
 * included. SinfonIA does not verify conformity and says so on every page.
 */

export const FOOD_DOSSIER_FEATURE = 'FOOD_DOSSIER';
export const FOOD_PACKAGE_FEATURE = 'FOOD_PACKAGE';
export const FOOD_DOSSIER_MAX_FILES = 300;
export const FOOD_DOSSIER_MAX_BYTES = 250 * 1024 * 1024;

const DISCLAIMER = 'Estratto di SinfonIA — conformità non verificata.';
const it = (d: string | null | undefined) =>
  d ? d.slice(0, 10).split('-').reverse().join('/') : '';
const num = (v: string) => v.replace('.', ',');
const pointName = (p: { code: string | null; name: string }) =>
  `${p.code ? `${p.code} · ` : ''}${p.name}`;
const limits = (r: { minValue: string | null; maxValue: string | null; unit: string | null }) => {
  const u = r.unit ? ` ${r.unit}` : '';
  if (r.minValue !== null && r.maxValue !== null)
    return `${num(r.minValue)}–${num(r.maxValue)}${u}`;
  if (r.maxValue !== null) return `≤ ${num(r.maxValue)}${u}`;
  if (r.minValue !== null) return `≥ ${num(r.minValue)}${u}`;
  return '';
};
const whoOf = (x: { by: string | null; viaDelegation: boolean }) =>
  x.viaDelegation ? 'con una delega' : (x.by ?? '');
const EVENT_LABELS: Record<string, string> = {
  CREATED: 'creato',
  UPDATED: 'modificato',
  ARCHIVED: 'archiviato',
};
/** The fields of a point as its history keeps them (a snapshot of the row). */
type PointSnapshot = {
  name?: string;
  minValue?: string | number | null;
  maxValue?: string | number | null;
  unit?: string | null;
  frequency?: keyof typeof POINT_FREQUENCY_LABELS;
  correctiveAction?: string | null;
};

export type FoodDossier = { fileName: string; content: Buffer; sha256: string; pdfSha256: string };

export async function createFoodDossier(
  db: PrismaClient,
  storage: StorageService,
  actor: FoodSafetyActor,
  input: { establishmentId: string; from?: string; to?: string },
  now = new Date(),
): Promise<FoodDossier> {
  await requireFoodSafety(db, actor.orgId);
  if (!actor.seesAll) {
    throw new FoodSafetyError(
      'Il dossier si crea da chi vede tutto l’HACCP dell’azienda',
      403,
      'FOOD_SAFETY_FORBIDDEN',
    );
  }
  const range = rangeOf(input, now);
  if (range.to > todayInRome(now)) {
    throw new FoodSafetyError('Il periodo non può finire nel futuro');
  }
  const est = await db.foodEstablishment.findFirst({
    where: { id: input.establishmentId, orgId: actor.orgId },
    include: {
      plans: { where: { state: { not: 'DRAFT' } }, orderBy: { version: 'asc' } },
      points: { orderBy: [{ code: 'asc' }, { name: 'asc' }] },
    },
  });
  if (!est) throw new FoodSafetyError('Stabilimento non trovato', 404, 'FOOD_SAFETY_NOT_FOUND');
  const startDay = range.start;
  const endDay = range.end;

  // The plans in force in the period: approved before its end, not replaced before its start.
  const approved = est.plans.filter((p) => p.approvedOn);
  const plans = approved.filter((p, i) => {
    const next = approved[i + 1];
    return (
      p.approvedOn !== null &&
      p.approvedOn < endDay &&
      (!next?.approvedOn || next.approvedOn > startDay)
    );
  });

  const points = est.points.filter((p) => p.createdAt < endDay);
  const histories = await Promise.all(points.map((p) => listPointHistory(db, actor, p.id)));
  const pointChanges = points.flatMap((p, i) =>
    histories[i]
      .filter((e) => e.createdAt >= startDay && e.createdAt < endDay)
      .map((e) => ({ point: p, event: e })),
  );

  const readings: ReadingView[] = (
    await listReadings(db, actor, { establishmentId: est.id, from: range.from, to: range.to }, now)
  ).sort((a, b) => a.measuredAt.getTime() - b.measuredAt.getTime());

  const years: number[] = [];
  for (let y = Number(range.from.slice(0, 4)); y <= Number(range.to.slice(0, 4)); y++) {
    years.push(y);
  }
  const ncs: NcView[] = (
    await Promise.all(
      years.map((year) => listNonConformities(db, actor, { establishmentId: est.id, year })),
    )
  )
    .flat()
    .filter((n) => n.openedAt < endDay && (!n.closedAt || n.closedAt >= startDay))
    .sort((a, b) => a.year - b.year || a.number - b.number);

  const lotSummaries = (await listLots(db, actor, { establishmentId: est.id }, now)).filter(
    (l) => l.producedOn.slice(0, 10) >= range.from && l.producedOn.slice(0, 10) <= range.to,
  );
  const lots: LotDetail[] = [];
  for (const l of lotSummaries.sort((a, b) => a.producedOn.localeCompare(b.producedOn))) {
    lots.push(await getLot(db, actor, l.id, now));
  }
  const lotIds = new Set(lots.map((l) => l.id));
  const recalls: RecallDetail[] = [];
  for (const r of await listRecalls(db, actor)) {
    if (r.lots.some((l) => lotIds.has(l.id))) recalls.push(await getRecall(db, actor, r.id));
  }
  recalls.sort((a, b) => a.year - b.year || a.number - b.number);

  const [company, author, delegate] = await Promise.all([
    db.tenant.findUnique({ where: { id: actor.orgId }, select: { name: true } }),
    db.user.findUnique({ where: { id: actor.userId }, select: { email: true } }),
    actor.actorOrgId
      ? db.tenant.findUnique({ where: { id: actor.actorOrgId }, select: { name: true } })
      : null,
  ]);
  const companyName = company?.name ?? '';

  const docs = await citedDocuments(db, actor, [
    ...plans.map((p) => ({ id: p.documentId, where: `piano versione ${p.version}` })),
    ...readings.flatMap((r) =>
      r.photos.map((ph) => ({
        id: ph.document.id,
        where: `rilevazione del ${italianDateTime(r.measuredAt)}`,
      })),
    ),
    ...lots.flatMap((l) => [
      ...l.inputs.map((x) => ({
        id: x.document?.id ?? null,
        where: `ingresso nel lotto ${l.code}`,
      })),
      ...l.outputs.map((x) => ({
        id: x.document?.id ?? null,
        where: `uscita del lotto ${l.code}`,
      })),
    ]),
    ...recalls.flatMap((r) => [
      ...r.notices.map((n) => ({
        id: n.document?.id ?? null,
        where: `avviso del ${RECALL_KIND_LABELS[r.kind].toLowerCase()} R ${r.number}/${r.year}`,
      })),
      ...r.authorities.map((a) => ({
        id: a.document?.id ?? null,
        where: `comunicazione all’autorità R ${r.number}/${r.year}`,
      })),
    ]),
  ]);
  const withFile = docs.listed.filter((d) => d.file);
  const included = withFile.slice(0, FOOD_DOSSIER_MAX_FILES);
  const left = withFile.length - included.length;
  const bytes = included.reduce((sum, d) => sum + (d.file?.fileSize ?? 0), 0);
  if (bytes > FOOD_DOSSIER_MAX_BYTES) {
    throw new FoodSafetyError(
      `Il dossier sarebbe troppo grande (${Math.ceil(bytes / 1024 / 1024)} MB, al massimo ${
        FOOD_DOSSIER_MAX_BYTES / 1024 / 1024
      } MB): scegli un periodo più breve`,
      409,
      'FOOD_DOSSIER_TOO_LARGE',
    );
  }
  const ref = (id: string | null | undefined) => docs.label(id ?? null);

  const sections: PdfSection[] = [
    {
      heading: 'Piano di autocontrollo nel periodo',
      note: 'Le versioni approvate come le ha registrate l’azienda: SinfonIA non scrive il piano.',
      rows: [
        [
          'Versione',
          'Stato',
          'Approvato il',
          'Responsabile',
          'Ruolo',
          'Revisione entro',
          'Documento',
        ],
        ...plans.map((p) => [
          String(p.version),
          p.state === 'APPROVED' ? 'in vigore' : 'sostituito',
          it(p.approvedOn?.toISOString()),
          p.responsibleName ?? '',
          p.responsibleRole ?? '',
          it(p.reviewDueOn?.toISOString()),
          ref(p.documentId),
        ]),
      ],
    },
    {
      heading: 'Punti di controllo',
      note: 'I limiti sono quelli scritti dal responsabile nel piano.',
      rows: [
        ['Punto', 'Tipo', 'CCP', 'Frequenza', 'Limiti', 'Azione correttiva', 'Versione', 'Stato'],
        ...points.map((p) => [
          pointName(p),
          POINT_KIND_LABELS[p.kind],
          p.ccp ? 'sì' : 'no',
          POINT_FREQUENCY_LABELS[p.frequency],
          limits({
            minValue: p.minValue?.toString() ?? null,
            maxValue: p.maxValue?.toString() ?? null,
            unit: p.unit,
          }),
          p.correctiveAction ?? '',
          String(p.version),
          p.archivedAt ? `archiviato il ${it(p.archivedAt.toISOString())}` : 'attivo',
        ]),
      ],
    },
    {
      heading: 'Modifiche ai punti nel periodo',
      rows: [
        ['Data', 'Punto', 'Versione', 'Che cosa', 'Limiti', 'Frequenza', 'Motivo', 'Chi'],
        ...pointChanges.map(({ point, event }) => {
          const s = (event.snapshot ?? {}) as PointSnapshot;
          return [
            italianDateTime(event.createdAt),
            pointName({ code: point.code, name: s.name ?? point.name }),
            String(event.version),
            EVENT_LABELS[event.eventType] ?? event.eventType,
            limits({
              minValue: s.minValue == null ? null : String(s.minValue),
              maxValue: s.maxValue == null ? null : String(s.maxValue),
              unit: s.unit ?? null,
            }),
            s.frequency ? POINT_FREQUENCY_LABELS[s.frequency] : '',
            event.reason ?? '',
            whoOf(event),
          ];
        }),
      ],
    },
    {
      heading: 'Rilevazioni',
      note: `Le rilevazioni annullate restano, con il motivo.${
        readings.length >= 1000
          ? ' Sono riportate le prime 1000: scegli un periodo più breve per averle tutte.'
          : ''
      }`,
      rows: [
        [
          'Data e ora',
          'Punto',
          'Lotto',
          'Valore',
          'Limiti',
          'Esito',
          'Registrata da',
          'Note',
          'Foto',
          'NC',
          'Annullata',
        ],
        ...readings.map((r) => [
          `${italianDateTime(r.measuredAt)}${r.late ? ` (registrata il ${italianDateTime(r.createdAt)})` : ''}`,
          pointName(r.point),
          r.lot?.code ?? '',
          r.value !== null ? `${num(r.value)}${r.unit ? ` ${r.unit}` : ''}` : '',
          limits(r),
          r.conform ? 'conforme' : 'NON conforme',
          whoOf(r),
          r.notes ?? '',
          r.photos.map((p) => ref(p.document.id)).join(', '),
          r.nonConformity ? `${r.nonConformity.number}/${r.nonConformity.year}` : '',
          r.voided
            ? `${italianDateTime(r.voided.at)}${r.voided.reason ? `: ${r.voided.reason}` : ''}`
            : '',
        ]),
      ],
    },
    {
      heading: 'Non conformità',
      rows: [
        [
          'N.',
          'Aperta il',
          'Punto',
          'Lotto',
          'Descrizione',
          'Stato',
          'Azione',
          'Prodotto',
          'Chiusa il',
          'Passaggi',
        ],
        ...ncs.map((n) => [
          `${n.number}/${n.year}`,
          italianDateTime(n.reading?.measuredAt ?? n.openedAt),
          n.point ? pointName(n.point) : '',
          n.lot?.code ?? '',
          n.description,
          NC_STATE_LABELS[n.state],
          n.actionTaken ?? '',
          n.productDecision
            ? `${PRODUCT_DECISION_LABELS[n.productDecision]}${n.productNotes ? `: ${n.productNotes}` : ''}`
            : '',
          n.closedAt ? italianDateTime(n.closedAt) : '',
          n.events
            .map(
              (e) =>
                `${italianDateTime(e.createdAt)} ${NC_STATE_LABELS[e.state]}${e.note ? `: ${e.note}` : ''}${
                  whoOf(e) ? ` (${whoOf(e)})` : ''
                }`,
            )
            .join(' | '),
        ]),
      ],
    },
    {
      heading: 'Lotti prodotti nel periodo',
      rows: [
        [
          'Lotto',
          'Prodotto',
          'Prodotto il',
          'Quantità',
          'Data in etichetta',
          'Stato',
          'Uscito',
          'Usato in altri lotti',
        ],
        ...lots.map((l) => {
          const u = LOT_UNIT_LABELS[l.unit];
          return [
            l.code,
            l.product,
            it(l.producedOn),
            `${num(l.quantity)} ${u}`,
            it(l.bestBefore),
            LOT_STATE_LABELS[l.state],
            `${num(l.shipped)} ${u}`,
            l.usedIn.map((x) => x.lot.code).join(', '),
          ];
        }),
      ],
    },
    {
      heading: 'Ingressi nei lotti (un passo indietro)',
      note: 'Le righe annullate restano, con il motivo.',
      rows: [
        ['Lotto', 'Da', 'Lotto di origine', 'Ricevuto il', 'Quantità', 'Documento', 'Annullato'],
        ...lots.flatMap((l) =>
          l.inputs.map((x) => [
            l.code,
            x.sourceLot
              ? `lotto ${x.sourceLot.code} (${x.sourceLot.product})`
              : [x.supplierName, x.supplierVat].filter(Boolean).join(' · '),
            x.supplierLot ?? '',
            it(x.receivedOn),
            x.quantity ? `${num(x.quantity)}${x.unit ? ` ${LOT_UNIT_LABELS[x.unit]}` : ''}` : '',
            ref(x.document?.id),
            x.voided ? `${italianDateTime(x.voided.at)}: ${x.voided.reason ?? ''}` : '',
          ]),
        ),
      ],
    },
    {
      heading: 'Uscite dei lotti (un passo avanti)',
      rows: [
        ['Lotto', 'A', 'Spedito il', 'Quantità', 'Documento', 'Annullato'],
        ...lots.flatMap((l) =>
          l.outputs.map((x) => [
            l.code,
            x.kind === 'DIRECT_SALE'
              ? 'vendita diretta'
              : [x.customerName, x.customerVat].filter(Boolean).join(' · '),
            it(x.shippedOn),
            `${num(x.quantity)} ${LOT_UNIT_LABELS[l.unit]}`,
            ref(x.document?.id),
            x.voided ? `${italianDateTime(x.voided.at)}: ${x.voided.reason ?? ''}` : '',
          ]),
        ),
      ],
    },
    {
      heading: 'Ritiri e richiami di questi lotti',
      note: 'SinfonIA non avvisa clienti né autorità: qui c’è quello che l’azienda ha registrato.',
      rows: [
        [
          'N.',
          'Tipo',
          'Stato',
          'Motivo',
          'Lotti',
          'Aperto il',
          'Avvisi',
          'Autorità',
          'Chiuso il',
          'Esito',
        ],
        ...recalls.map((r) => [
          `R ${r.number}/${r.year}`,
          RECALL_KIND_LABELS[r.kind],
          RECALL_STATE_LABELS[r.state],
          r.reason,
          r.lots.map((l) => l.code).join(', '),
          italianDateTime(new Date(r.openedAt)),
          r.notices
            .map(
              (n) =>
                `${n.kind === 'PUBLIC' ? 'al pubblico' : (n.customerName ?? '')} il ${it(n.notifiedOn)}${
                  n.channel ? ` (${RECALL_CHANNEL_LABELS[n.channel].toLowerCase()})` : ''
                }${n.document ? ` ${ref(n.document.id)}` : ''}`,
            )
            .join(' | '),
          r.authorities
            .map(
              (a) =>
                `${a.authority} il ${it(a.sentOn)}${a.document ? ` ${ref(a.document.id)}` : ''}`,
            )
            .join(' | '),
          r.closedAt ? italianDateTime(new Date(r.closedAt)) : '',
          r.state === 'CLOSED'
            ? `${r.outcome ?? ''}${r.destination ? ` · ${RECALL_DESTINATION_LABELS[r.destination]}` : ''}${
                r.destinationNotes ? `: ${r.destinationNotes}` : ''
              }`
            : '',
        ]),
      ],
    },
    {
      heading: 'Documenti citati',
      note: [
        docs.reserved > 0 ? `Documenti riservati non inclusi: ${docs.reserved}.` : '',
        left > 0
          ? `Oltre ${FOOD_DOSSIER_MAX_FILES} file: ${left} documenti sono elencati ma non inclusi nel pacchetto.`
          : 'I file sono nella cartella «documenti» del pacchetto ZIP.',
      ]
        .filter(Boolean)
        .join(' '),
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
  const period = `dal ${it(range.from)} al ${it(range.to)}`;
  const title = `Dossier HACCP ${est.name} ${period}`;
  const pdf = await sectionsPdf({
    title,
    cover: [
      DISCLAIMER,
      `Azienda: ${companyName}`,
      `Stabilimento: ${est.name}${
        est.registrationNumber ? ` – registrazione ${est.registrationNumber}` : ''
      }${est.approvalNumber ? ` – riconoscimento ${est.approvalNumber}` : ''}`,
      `Periodo: ${period}`,
      `Punti: ${points.length} · rilevazioni: ${readings.length} · non conformità: ${ncs.length} · lotti: ${lots.length} · ritiri e richiami: ${recalls.length}`,
      `Creato il ${createdAt} da ${who}`,
      'Riporta quello che è registrato in SinfonIA al momento della creazione. Non è un attestato di conformità e non sostituisce il piano di autocontrollo né i controlli ufficiali.',
      'Le impronte SHA-256 di questo file e del pacchetto ZIP restano registrate in SinfonIA: «Verifica un file» nella pagina HACCP dice se un file è uno di questi, senza modifiche.',
    ],
    footer: `${title} – creato il ${createdAt} – ${DISCLAIMER}`,
    sections,
  });
  const pdfSha256 = createHash('sha256').update(pdf).digest('hex');
  const base = tableFileName(
    `Dossier HACCP ${est.name} ${range.from} ${range.to} ${companyName}`,
    'pdf',
  )
    .slice(0, -'.pdf'.length)
    .slice(0, 180);
  const pdfName = `${base}.pdf`;
  const files: ZipEntry[] = [{ name: pdfName, content: pdf }];
  const includedIds = new Set(included.map((d) => d.documentId));
  const documents: Array<{
    ref: string;
    title: string;
    citedIn: string[];
    fileName: string | null;
    sha256: string | null;
    path: string | null;
    included: boolean;
  }> = [];
  for (const d of docs.listed) {
    if (!d.file || !includedIds.has(d.documentId)) {
      documents.push({
        ref: d.ref,
        title: d.title,
        citedIn: [...d.where],
        fileName: d.file?.fileName ?? null,
        sha256: d.file?.contentHash ?? null,
        path: null,
        included: false,
      });
      continue;
    }
    const content = await storage.read(actor.orgId, d.file.storagePath);
    // The file must be the one recorded: a changed or damaged copy never leaves.
    if (createHash('sha256').update(content).digest('hex') !== d.file.contentHash) {
      throw new FoodSafetyError(
        `Il file del documento ${d.ref} non corrisponde all’impronta registrata: il dossier non è stato creato`,
        409,
        'FOOD_DOSSIER_FILE_CHANGED',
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
      included: true,
    });
  }
  const manifest = {
    kind: 'SinfonIA – dossier HACCP per l’audit',
    company: companyName,
    establishment: est.name,
    from: range.from,
    to: range.to,
    createdAt: now.toISOString(),
    preparedBy: who,
    pdf: { path: pdfName, sha256: pdfSha256 },
    documents,
    reservedDocuments: docs.reserved,
    notIncluded: left,
  };
  const index = [
    title,
    `Creato il ${createdAt} da ${who}`,
    DISCLAIMER,
    '',
    pdfName,
    `  SHA-256 ${pdfSha256}`,
    '',
    ...documents.flatMap((d) => [
      `${d.ref} ${d.title} (${d.citedIn.join(', ')})`,
      d.path
        ? `  ${d.path}\n  SHA-256 ${d.sha256 ?? ''}`
        : d.fileName
          ? `  non incluso (oltre ${FOOD_DOSSIER_MAX_FILES} file): ${d.fileName}\n  SHA-256 ${d.sha256 ?? ''}`
          : '  senza file',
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

  const by = actor.actorOrgId ? { actorOrgId: actor.actorOrgId } : {};
  const filters = { establishmentId: est.id, from: range.from, to: range.to, ...by };
  await withTransaction(db, async (tx) => {
    await tx.registerExport.createMany({
      data: [
        {
          orgId: actor.orgId,
          feature: FOOD_DOSSIER_FEATURE,
          format: 'pdf',
          fileName: pdfName,
          sha256: pdfSha256,
          rows: readings.length,
          filters,
          createdBy: actor.userId,
        },
        {
          orgId: actor.orgId,
          feature: FOOD_PACKAGE_FEATURE,
          format: 'zip',
          fileName,
          sha256,
          rows: included.length,
          filters,
          createdBy: actor.userId,
        },
      ],
    });
    await new AuditService(tx).logEvent({
      tenantId: actor.orgId,
      userId: actor.userId,
      eventType: 'FOOD_DOSSIER_EXPORTED',
      payload: { ...filters, fileName, sha256, pdfSha256, files: included.length },
    });
  });
  return { fileName, content, sha256, pdfSha256 };
}
