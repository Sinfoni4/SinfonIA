import { createHash } from 'node:crypto';

import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';
import { sectionsPdf, tableFileName, type PdfSection } from '../../shared/table-file.js';
import { zip, type ZipEntry } from '../../shared/zip.js';
import { toIsoDate } from '../compliance/compliance.dates.js';
import { citedDocuments, italianDateTime, safeName } from '../documents/dossier-documents.js';
import { LOT_STATE_LABELS } from '../food-safety/food-safety.catalog.js';

import {
  BALANCE_HEADER,
  balanceRows,
  buildRegister,
  campaignOf,
  companyName,
  coverOf,
  harvestSummary,
  periodOf,
  REGISTER_HEADER,
  WINE_DOSSIER_FEATURE,
  WINE_PACKAGE_FEATURE,
} from './winery-export.service.js';
import {
  PRODUCT_CATEGORY_LABELS,
  VESSEL_KIND_LABELS,
  WINE_COLOR_LABELS,
} from './winery.catalog.js';
import { requireWinery, wineryOf, WineryError, type WineryActor } from './winery.service.js';

import type { StorageService } from '../../data/storage/storage.service.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase 7D-3b (AGR-04): the dossier of a cellar for a period (at most 366 days). A PDF (the cellar
 * with its codes, the vessels with the retired ones, the products with their yield threshold, the
 * opening stock with the voided rows, the balances at the start and at the end, the whole register
 * of the period with the voided operations, the harvest summary of the campaigns it touches, the
 * HACCP lots of the bottlings) and, in a ZIP, the files of the archive documents cited in the
 * operations of the period that the person may see, a manifest with the SHA-256 of every file and
 * a readable index. Both files are recorded among the exports: «Verifica un file» recognises them.
 * Reserved documents are counted, never included; beyond 300 files the rest is listed as not
 * included. SinfonIA sends nothing to the SIAN and does not verify conformity.
 */

export const WINE_DOSSIER_MAX_FILES = 300;
export const WINE_DOSSIER_MAX_BYTES = 250 * 1024 * 1024;

const DISCLAIMER = 'Registro interno di cantina — conformità non verificata.';
const it = (d: string) => d.split('-').reverse().join('/');
const num = (v: string) => v.replace('.', ',');

export type WineDossier = { fileName: string; content: Buffer; sha256: string; pdfSha256: string };

export async function createWineDossier(
  db: PrismaClient,
  storage: StorageService,
  actor: WineryActor,
  wineryId: string,
  input: { from?: string; to?: string },
  now = new Date(),
): Promise<WineDossier> {
  await requireWinery(db, actor.orgId);
  const winery = await wineryOf(db, actor, wineryId);
  const { from, to } = periodOf(input, now);
  const register = await buildRegister(db, actor, wineryId, from, to);
  const [vessels, products, stocks, author, delegate] = await Promise.all([
    db.wineVessel.findMany({
      where: { orgId: actor.orgId, wineryId },
      orderBy: [{ retiredAt: { sort: 'desc', nulls: 'first' } }, { code: 'asc' }],
    }),
    db.wineProduct.findMany({
      where: { orgId: actor.orgId },
      orderBy: [{ archivedAt: { sort: 'desc', nulls: 'first' } }, { name: 'asc' }],
    }),
    db.wineOpeningStock.findMany({
      where: { orgId: actor.orgId, wineryId },
      orderBy: { createdAt: 'asc' },
    }),
    db.user.findUnique({ where: { id: actor.userId }, select: { email: true } }),
    actor.actorOrgId
      ? db.tenant.findUnique({ where: { id: actor.actorOrgId }, select: { name: true } })
      : null,
  ]);
  const company = await companyName(db, actor.orgId);
  const codes = new Map(vessels.map((v) => [v.id, v.code]));

  // The campaigns the period touches (one or two), for the harvest summary.
  const campaigns = [...new Set([campaignOf(from), campaignOf(to)])];
  const harvests = await Promise.all(
    campaigns.map((c) => harvestSummary(db, actor, wineryId, c, now)),
  );

  // The HACCP lots created with the bottlings of the period.
  const lotIds = register.operations.map((o) => o.foodLotId).filter((x): x is string => !!x);
  const lots =
    lotIds.length > 0
      ? await db.foodLot.findMany({
          where: { orgId: actor.orgId, id: { in: lotIds } },
          select: {
            id: true,
            code: true,
            state: true,
            establishment: { select: { name: true } },
          },
        })
      : [];
  const lotOf = new Map(lots.map((l) => [l.id, l]));

  const docs = await citedDocuments(
    db,
    { orgId: actor.orgId, documents: actor.documents ?? 'none' },
    register.operations.map((o) => ({
      id: o.documentId,
      where: `operazione ${o.number}/${o.year}`,
    })),
  );
  const withFile = docs.listed.filter((d) => d.file);
  const included = withFile.slice(0, WINE_DOSSIER_MAX_FILES);
  const left = withFile.length - included.length;
  const bytes = included.reduce((sum, d) => sum + (d.file?.fileSize ?? 0), 0);
  if (bytes > WINE_DOSSIER_MAX_BYTES) {
    throw new WineryError(
      `Il fascicolo sarebbe troppo grande (${Math.ceil(bytes / 1024 / 1024)} MB, al massimo ${
        WINE_DOSSIER_MAX_BYTES / 1024 / 1024
      } MB): scegli un periodo più breve`,
      409,
      'WINERY_DOSSIER_TOO_LARGE',
    );
  }

  const sections: PdfSection[] = [
    {
      heading: 'Vasi vinari',
      rows: [
        ['Codice', 'Tipo', 'Materiale', 'Capacità (L)', 'Dismesso'],
        ...vessels.map((v) => [
          v.code,
          VESSEL_KIND_LABELS[v.kind],
          v.material ?? '',
          num(v.capacityLiters.toFixed(2)),
          v.retiredAt
            ? `il ${it(toIsoDate(v.retiredAt))}${v.retiredReason ? `: ${v.retiredReason}` : ''}`
            : '',
        ]),
      ],
    },
    {
      heading: 'Prodotti',
      rows: [
        ['Prodotto', 'Categoria', 'Denominazione', 'Annata', 'Colore', 'Soglia di resa (L/q)'],
        ...products.map((p) => [
          `${p.name}${p.archivedAt ? ' (archiviato)' : ''}`,
          PRODUCT_CATEGORY_LABELS[p.category],
          p.denomination ?? '',
          p.vintage ? String(p.vintage) : '',
          p.color ? WINE_COLOR_LABELS[p.color] : '',
          p.yieldThreshold ? num(p.yieldThreshold.toFixed(2)) : '',
        ]),
      ],
    },
    {
      heading: 'Giacenza iniziale',
      note: 'Le righe annullate restano, con il motivo, e non contano.',
      rows: [
        ['Vaso', 'Prodotto', 'Litri', 'Data', 'Annullata', 'Motivo'],
        ...stocks.map((s) => [
          s.vesselId ? (codes.get(s.vesselId) ?? '?') : 'Confezionato',
          s.productId ? register.productName(s.productId) : '—',
          num(s.liters.toFixed(2)),
          it(toIsoDate(s.onDate)),
          s.voidedAt ? italianDateTime(s.voidedAt) : '',
          s.voidReason ?? '',
        ]),
      ],
    },
    {
      heading: `Saldi al ${it(dayBefore(from))} (prima del periodo)`,
      rows: [BALANCE_HEADER, ...balanceRows(register.startLines)],
    },
    {
      heading: 'Registro del periodo',
      note: 'Una riga per movimento. Le operazioni annullate restano, con il motivo, e non contano nei saldi.',
      rows: [
        [...REGISTER_HEADER, 'Documento in archivio'],
        ...register.rows.map((row, i) => [...row, docs.label(register.docOf[i] ?? null)]),
      ],
    },
    {
      heading: `Saldi al ${it(to)}`,
      rows: [BALANCE_HEADER, ...balanceRows(register.endLines)],
    },
    ...harvests.map((h) => ({
      heading: `Riepilogo della vendemmia ${h.campaign}/${h.campaign + 1}`,
      note: 'Riepilogo interno: non è la dichiarazione di vendemmia né quella di produzione.',
      rows: [
        ['Voce', 'Nome', 'Chili', 'Litri', 'Resa (L/q)'],
        ...h.grapes.map((g) => [`Uve: ${g.productName}`, g.origin, num(g.kg), '', '']),
        ...h.vinifications.map((v) => [
          `Vinificazione: ${v.productName}`,
          v.threshold ? `soglia scritta ${num(v.threshold)} L/q` : '',
          num(v.kg),
          num(v.liters),
          num(v.yieldPerQuintal),
        ]),
      ],
    })),
    {
      heading: 'Lotti HACCP degli imbottigliamenti',
      rows: [
        ['Operazione', 'Lotto', 'Stabilimento', 'Stato'],
        ...register.operations
          .filter((o) => o.foodLotId)
          .map((o) => {
            const lot = lotOf.get(o.foodLotId!);
            return [
              `${o.number}/${o.year}`,
              lot?.code ?? o.lotCode ?? '',
              lot?.establishment.name ?? '',
              lot ? LOT_STATE_LABELS[lot.state] : '',
            ];
          }),
      ],
    },
    {
      heading: 'Documenti citati',
      note: [
        docs.reserved > 0 ? `Documenti riservati non inclusi: ${docs.reserved}.` : '',
        left > 0
          ? `Oltre ${WINE_DOSSIER_MAX_FILES} file: ${left} documenti sono elencati ma non inclusi nel pacchetto.`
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
  const period = `dal ${it(from)} al ${it(to)}`;
  const title = `Fascicolo della cantina ${winery.name} ${period}`;
  const pdf = await sectionsPdf({
    title,
    cover: [
      ...coverOf(company, winery, `Periodo: ${period}`, createdAt).filter(
        (line) => !line.startsWith('Creato il') && !line.startsWith('L’impronta'),
      ),
      `Vasi: ${vessels.length} · prodotti: ${products.length} · operazioni nel periodo: ${register.operations.length}`,
      `Creato il ${createdAt} da ${who}`,
      'Riporta quello che è registrato in SinfonIA al momento della creazione. Non è un attestato di conformità e non sostituisce i registri telematici ufficiali (SIAN).',
      'Le impronte SHA-256 di questo file e del pacchetto ZIP restano registrate in SinfonIA: «Verifica un file» nella pagina Cantina dice se un file è uno di questi, senza modifiche.',
    ],
    footer: `${title} – creato il ${createdAt} – ${DISCLAIMER}`,
    sections,
  });
  const pdfSha256 = createHash('sha256').update(pdf).digest('hex');
  const base = tableFileName(
    `Fascicolo della cantina ${winery.name} ${from} ${to} ${company}`,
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
      throw new WineryError(
        `Il file del documento ${d.ref} non corrisponde all’impronta registrata: il fascicolo non è stato creato`,
        409,
        'WINERY_DOSSIER_FILE_CHANGED',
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
    kind: 'SinfonIA – fascicolo della cantina',
    company,
    winery: winery.name,
    from,
    to,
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
          ? `  non incluso (oltre ${WINE_DOSSIER_MAX_FILES} file): ${d.fileName}\n  SHA-256 ${d.sha256 ?? ''}`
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
  const filters = { wineryId, from, to, ...by };
  await withTransaction(db, async (tx) => {
    await tx.registerExport.createMany({
      data: [
        {
          orgId: actor.orgId,
          feature: WINE_DOSSIER_FEATURE,
          format: 'pdf',
          fileName: pdfName,
          sha256: pdfSha256,
          rows: register.operations.length,
          filters,
          createdBy: actor.userId,
        },
        {
          orgId: actor.orgId,
          feature: WINE_PACKAGE_FEATURE,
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
      eventType: 'WINE_DOSSIER_EXPORTED',
      payload: { ...filters, fileName, sha256, pdfSha256, files: included.length },
    });
  });
  return { fileName, content, sha256, pdfSha256 };
}

function dayBefore(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}
