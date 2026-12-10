import { type Prisma } from '@prisma/client';

import { AuditService } from '../../data/services/audit.service.js';
import { isItalianRegion, ITALIAN_REGIONS } from '../../modules/italian-regions.js';
import { sectorFeatureApplies } from '../../modules/sector-features.js';
import {
  eerHazardous,
  normalizeEer,
  WASTE_CATALOG,
  wasteCatalogFor,
  type WasteCatalogEntry,
} from '../../modules/waste-catalog.js';
import { parseIsoDate, todayInRome, toIsoDate } from '../compliance/compliance.dates.js';
import { documentWhere, type DocumentReach } from '../land/land-tenure.js';
import {
  evaluateRule,
  parseFacts,
  PAC_OUTCOME_LABELS,
  type Facts,
  type PacOutcome,
  type RuleReason,
} from '../pac/pac-rule-engine.js';
import { contentOf, PAC_RULE_SCOPE_LABELS } from '../pac/pac-rules.service.js';

import { syncObligations, syncPartnerDeadline } from './waste-deadlines.js';
import { WASTE_ANSWER_FACTS, WASTE_FACTS } from './waste-facts.js';
import { refreshSite } from './waste-stock.js';

import type { PrismaLike, PrismaTx } from '../../data/types/prisma.js';
import type {
  PacRuleScope,
  PrismaClient,
  WastePartnerKind,
  WastePhysicalState,
  WasteRegime,
} from '@prisma/client';

/**
 * Fase 7B-1 (AGR-09): the waste of a company, the same for farms and artisans.
 *
 * - The company answers a few questions once; each site is screened against the published rules
 *   on waste of the console (the rule engine of the CAP, with the facts of waste-facts.ts). The
 *   outcome is a suggestion with its reasons: a person confirms the regime of the site, with a
 *   note and, if they have it, a document. SinfonIA never registers a company to RENTRI.
 * - An EER code is first proposed (typical list or by hand) and counts only when a person
 *   confirms it; its «*» says whether it is hazardous.
 * - Transporters, plants and collection circuits keep the data to check before a shipment; a date
 *   gone or near is shown, and the first expiry is a deadline in the calendar (Fase 7B-2). The
 *   shipments (FIR, deliveries) and the register are in waste-register.service.ts.
 */

export const WASTE_FEATURE = 'waste_records';

export class WasteError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 = 400,
    readonly code = 'WASTE_INVALID',
  ) {
    super(message);
    this.name = 'WasteError';
  }
}

export type WasteActor = {
  orgId: string;
  userId: string;
  documents: DocumentReach;
  /**
   * Fase 7B-3: the organization a delegate acts from (a CAA, a consultant). The people of the
   * company are never shown to a delegate, and the activity log says who acted for whom.
   */
  actorOrgId?: string;
};

type Db = PrismaClient;

export const WASTE_REGIME_LABELS: Record<WasteRegime, string> = {
  RENTRI_REGISTERED: 'Iscritta al RENTRI',
  NOT_REGISTERED: 'Non iscritta: FIR dall’area dei produttori non iscritti',
  EXCLUDED: 'Esclusa: conservazione dei FIR per 3 anni',
  TO_VERIFY: 'Da verificare',
};

export const WASTE_PHYSICAL_STATE_LABELS: Record<WastePhysicalState, string> = {
  POWDER: 'Solido pulverulento',
  SOLID: 'Solido non pulverulento',
  SLUDGE: 'Fangoso palabile',
  LIQUID: 'Liquido',
};

export const WASTE_PARTNER_KIND_LABELS: Record<WastePartnerKind, string> = {
  TRANSPORTER: 'Trasportatore',
  PLANT: 'Impianto di destinazione',
  INTERMEDIARY: 'Intermediario',
  CIRCUIT: 'Circuito organizzato di raccolta',
  COLLECTION_CENTER: 'Centro di raccolta',
};

const MAX_TEXT = 500;
const MAX_NOTE = 2000;
/** A date is shown as near when it comes within this many days. */
const NEAR_DAYS = 60;
const HAZARD_CLASS = /^HP(1[0-5]|[1-9])$/;
const OPERATION = /^(R(1[0-3]|[1-9])|D(1[0-5]|[1-9]))$/;

// --- small helpers ------------------------------------------------------------------------------

function textOf(value: string | null | undefined, label: string, max = MAX_TEXT): string | null {
  const clean = (value ?? '').trim();
  if (clean.length > max) throw new WasteError(`${label}: al massimo ${max} caratteri`);
  return clean || null;
}

function requiredText(value: string | null | undefined, label: string, min = 2): string {
  const clean = textOf(value, label);
  if (!clean || clean.length < min) throw new WasteError(`${label}: obbligatorio`);
  return clean;
}

function dayOf(value: string | null | undefined, label: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const day = parseIsoDate(value);
  if (!day) throw new WasteError(`${label}: data non valida`);
  return day;
}

function isoOrNull(d: Date | null): string | null {
  return d ? toIsoDate(d) : null;
}

function amountOf(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim().replace(',', '.');
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(text))
    throw new WasteError('Contributo annuo: importo non valido');
  return text;
}

function codesOf(values: readonly string[] | undefined, pattern: RegExp, label: string): string[] {
  const out = [...new Set((values ?? []).map((v) => v.trim().toUpperCase()).filter(Boolean))];
  if (out.length > 30) throw new WasteError(`${label}: troppi valori`);
  const bad = out.find((v) => !pattern.test(v));
  if (bad) throw new WasteError(`${label}: «${bad}» non è valido`);
  return out;
}

function eerList(values: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const v of values ?? []) {
    if (!v.trim()) continue;
    const code = normalizeEer(v);
    if (!code) throw new WasteError(`Codice EER non valido: «${v}»`);
    if (!out.includes(code)) out.push(code);
  }
  if (out.length > 200) throw new WasteError('Troppi codici EER');
  return out;
}

async function audit(tx: PrismaTx, actor: WasteActor, eventType: string, payload: object) {
  await new AuditService(tx).logEvent({
    tenantId: actor.orgId,
    userId: actor.userId,
    eventType,
    payload: actor.actorOrgId ? { ...payload, actorOrgId: actor.actorOrgId } : payload,
  });
}

/** A document of the archive the person sees, or null when none is given. */
async function documentOf(
  tx: PrismaTx,
  actor: WasteActor,
  id: string | null | undefined,
): Promise<string | null> {
  if (!id) return null;
  const where = documentWhere(actor.documents);
  const found = where
    ? await tx.companyDocument.findFirst({
        where: { ...where, id, orgId: actor.orgId, archivedAt: null },
        select: { id: true },
      })
    : null;
  if (!found) throw new WasteError('Documento non trovato nell’archivio');
  return found.id;
}

/** The function «Rifiuti» must be on for the company, and fit its sector. */
export async function requireWaste(db: PrismaLike, orgId: string): Promise<{ module: string }> {
  const org = await db.tenant.findUnique({
    where: { id: orgId },
    select: { module: true, enabledFeatures: true },
  });
  if (!org) throw new WasteError('Organizzazione non trovata', 404, 'WASTE_NOT_FOUND');
  const module = org.module ?? '';
  if (
    !org.enabledFeatures.includes(WASTE_FEATURE) ||
    !sectorFeatureApplies(WASTE_FEATURE, module)
  ) {
    throw new WasteError(
      'La funzione «Rifiuti» non è attiva per questa organizzazione',
      403,
      'WASTE_FEATURE_OFF',
    );
  }
  return { module };
}

/** When a date is gone or near, in words; null when it is far or missing. */
function dateWarning(label: string, day: Date | null, today: string): string | null {
  if (!day) return null;
  const iso = toIsoDate(day);
  const [y, m, d] = iso.split('-');
  if (iso < today) return `${label} scaduta il ${d}/${m}/${y}`;
  const days = Math.round((Date.parse(iso) - Date.parse(today)) / 86_400_000);
  return days <= NEAR_DAYS ? `${label} in scadenza il ${d}/${m}/${y}` : null;
}

// --- the views ----------------------------------------------------------------------------------

export type WasteProfileView = {
  answers: Facts;
  rentriNumber: string | null;
  rentriRegisteredOn: string | null;
  rentriCancelledOn: string | null;
  managedBy: string | null;
  annualFee: string | null;
  feePaidOn: string | null;
  registrationDocument: { id: string; title: string } | null;
  notes: string | null;
  updatedAt: string | null;
};

export type ScreeningResult = {
  code: string;
  versionId: string;
  version: number;
  title: string;
  scope: PacRuleScope;
  scopeLabel: string;
  outcome: PacOutcome;
  outcomeLabel: string;
  reasons: RuleReason[];
  missing: string[];
  sources: Array<{ url: string | null; reference: string | null }>;
};

export type ScreeningView = {
  id: string;
  siteId: string;
  facts: Facts;
  results: ScreeningResult[];
  suggested: WasteRegime;
  suggestedLabel: string;
  suggestedReason: string;
  confirmed: WasteRegime | null;
  confirmedLabel: string | null;
  confirmNote: string | null;
  confirmDocument: { id: string; title: string } | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  createdBy: string | null;
  createdAt: string;
};

export type WasteSiteView = {
  id: string;
  name: string;
  address: string | null;
  municipality: string | null;
  province: string | null;
  region: string | null;
  registeredOffice: boolean;
  storage: string | null;
  storageCriterion: string | null;
  employees: number | null;
  regime: WasteRegime | null;
  regimeLabel: string | null;
  regimeConfirmedAt: string | null;
  notes: string | null;
  archivedAt: string | null;
  types: number;
  lastScreening: ScreeningView | null;
};

export type WasteTypeView = {
  id: string;
  siteId: string | null;
  siteName: string | null;
  description: string;
  origin: string | null;
  catalogId: string | null;
  catalogNote: string | null;
  physicalState: WastePhysicalState | null;
  physicalStateLabel: string | null;
  proposedEer: string | null;
  eerCode: string | null;
  hazardous: boolean | null;
  hazardClasses: string[];
  destinationOp: string | null;
  analysisDocument: { id: string; title: string } | null;
  analysisOn: string | null;
  confirmed: boolean;
  confirmedBy: string | null;
  confirmedAt: string | null;
  confirmNote: string | null;
  /** What a person should look at. */
  warnings: string[];
  archivedAt: string | null;
};

export type WastePartnerView = {
  id: string;
  kind: WastePartnerKind;
  kindLabel: string;
  name: string;
  vatNumber: string | null;
  address: string | null;
  alboNumber: string | null;
  alboCategories: string[];
  alboExpiresOn: string | null;
  authorizationNumber: string | null;
  authorizationAuthority: string | null;
  authorizationExpiresOn: string | null;
  operations: string[];
  acceptedEer: string[];
  agreementNumber: string | null;
  agreementExpiresOn: string | null;
  document: { id: string; title: string } | null;
  notes: string | null;
  warnings: string[];
  archivedAt: string | null;
};

export type WasteOverview = {
  module: string;
  profile: WasteProfileView;
  /** The questions the company answers once. */
  questions: typeof WASTE_ANSWER_FACTS;
  sites: WasteSiteView[];
  catalog: Array<WasteCatalogEntry & { hazardous: boolean }>;
  counts: {
    types: number;
    toConfirm: number;
    partners: number;
    partnerWarnings: number;
    /** Fase 7B-2: the FIRs whose fourth copy is awaited, and those past their 3 months. */
    openForms: number;
    overdueForms: number;
  };
  /** How many published rules on waste the screening uses. */
  rules: number;
  /** The regions a site can be in. */
  regions: typeof ITALIAN_REGIONS;
};

async function emailsOf(
  db: PrismaLike,
  actor: WasteActor,
  ids: Array<string | null>,
): Promise<Map<string, string>> {
  // A delegate does not see who in the company did what.
  if (actor.actorOrgId) return new Map();
  const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  if (wanted.length === 0) return new Map();
  const users = await db.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, email: true },
  });
  return new Map(users.map((u) => [u.id, u.email]));
}

/** The title of a document, only if the person reaches it. */
async function titlesOf(
  db: PrismaLike,
  actor: WasteActor,
  ids: Array<string | null>,
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  const where = documentWhere(actor.documents);
  if (wanted.length === 0 || !where) return new Map();
  const docs = await db.companyDocument.findMany({
    where: { ...where, id: { in: wanted }, orgId: actor.orgId },
    select: { id: true, title: true },
  });
  return new Map(docs.map((d) => [d.id, d.title]));
}

function docRef(titles: Map<string, string>, id: string | null) {
  if (!id) return null;
  const title = titles.get(id);
  return title ? { id, title } : null;
}

type ScreeningRow = Prisma.WasteScreeningGetPayload<object>;

function screeningView(
  s: ScreeningRow,
  emails: Map<string, string>,
  titles: Map<string, string>,
): ScreeningView {
  return {
    id: s.id,
    siteId: s.siteId,
    facts: (s.facts as Facts | null) ?? {},
    results: (s.results as ScreeningResult[] | null) ?? [],
    suggested: s.suggested,
    suggestedLabel: WASTE_REGIME_LABELS[s.suggested],
    suggestedReason: s.suggestedReason,
    confirmed: s.confirmed,
    confirmedLabel: s.confirmed ? WASTE_REGIME_LABELS[s.confirmed] : null,
    confirmNote: s.confirmNote,
    confirmDocument: docRef(titles, s.confirmDocumentId),
    confirmedBy: s.confirmedBy ? (emails.get(s.confirmedBy) ?? null) : null,
    confirmedAt: s.confirmedAt?.toISOString() ?? null,
    createdBy: s.createdBy ? (emails.get(s.createdBy) ?? null) : null,
    createdAt: s.createdAt.toISOString(),
  };
}

function typeWarnings(t: {
  eerCode: string | null;
  proposedEer: string | null;
  hazardous: boolean | null;
  hazardClasses: string[];
  physicalState: WastePhysicalState | null;
  siteId: string | null;
  analysisDocumentId: string | null;
}): string[] {
  const out: string[] = [];
  if (!t.eerCode) {
    out.push(
      t.proposedEer ? 'Codice EER proposto: va confermato da una persona' : 'Manca il codice EER',
    );
  }
  if (t.eerCode && t.hazardous && t.hazardClasses.length === 0) {
    out.push('Rifiuto pericoloso senza caratteristiche di pericolo (HP)');
  }
  if (!t.physicalState) out.push('Manca lo stato fisico');
  if (!t.siteId) out.push('Manca la sede');
  return out;
}

function partnerWarnings(
  p: {
    kind: WastePartnerKind;
    alboNumber: string | null;
    alboExpiresOn: Date | null;
    authorizationNumber: string | null;
    authorizationExpiresOn: Date | null;
    agreementExpiresOn: Date | null;
  },
  today: string,
): string[] {
  const out: string[] = [];
  if ((p.kind === 'TRANSPORTER' || p.kind === 'INTERMEDIARY') && !p.alboNumber) {
    out.push('Manca l’iscrizione all’Albo gestori ambientali');
  }
  if (p.kind === 'PLANT' && !p.authorizationNumber)
    out.push('Manca l’autorizzazione dell’impianto');
  for (const w of [
    dateWarning('Iscrizione all’Albo', p.alboExpiresOn, today),
    dateWarning('Autorizzazione', p.authorizationExpiresOn, today),
    dateWarning('Convenzione', p.agreementExpiresOn, today),
  ]) {
    if (w) out.push(w);
  }
  return out;
}

function profileView(
  p: Prisma.WasteProfileGetPayload<object> | null,
  titles: Map<string, string>,
): WasteProfileView {
  return {
    answers: (p?.answers as Facts | null) ?? {},
    rentriNumber: p?.rentriNumber ?? null,
    rentriRegisteredOn: isoOrNull(p?.rentriRegisteredOn ?? null),
    rentriCancelledOn: isoOrNull(p?.rentriCancelledOn ?? null),
    managedBy: p?.managedBy ?? null,
    annualFee: p?.annualFee?.toFixed(2) ?? null,
    feePaidOn: isoOrNull(p?.feePaidOn ?? null),
    registrationDocument: docRef(titles, p?.registrationDocumentId ?? null),
    notes: p?.notes ?? null,
    updatedAt: p?.updatedAt.toISOString() ?? null,
  };
}

// --- reading ------------------------------------------------------------------------------------

export async function getWasteOverview(
  db: Db,
  actor: WasteActor,
  now: Date = new Date(),
): Promise<WasteOverview> {
  const { module } = await requireWaste(db, actor.orgId);
  const today = todayInRome(now);
  const [profile, sites, types, partners, rules, openForms] = await Promise.all([
    db.wasteProfile.findUnique({ where: { orgId: actor.orgId } }),
    db.wasteSite.findMany({
      where: { orgId: actor.orgId },
      orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { name: 'asc' }],
      include: {
        screenings: { orderBy: { createdAt: 'desc' }, take: 1 },
        _count: { select: { types: { where: { archivedAt: null } } } },
      },
    }),
    db.wasteType.findMany({
      where: { orgId: actor.orgId, archivedAt: null },
      select: { eerCode: true },
    }),
    db.wastePartner.findMany({ where: { orgId: actor.orgId, archivedAt: null } }),
    db.pacRuleVersion.count({ where: { state: 'PUBLISHED', rule: { domain: 'WASTE' } } }),
    db.wasteForm.findMany({
      where: { orgId: actor.orgId, state: 'OPEN' },
      select: { returnDueOn: true },
    }),
  ]);
  const screenings = sites.flatMap((s) => s.screenings);
  const emails = await emailsOf(db, actor, [
    ...screenings.flatMap((s) => [s.createdBy, s.confirmedBy]),
  ]);
  const titles = await titlesOf(db, actor, [
    profile?.registrationDocumentId ?? null,
    ...screenings.map((s) => s.confirmDocumentId),
  ]);
  return {
    module,
    profile: profileView(profile, titles),
    questions: WASTE_ANSWER_FACTS,
    sites: sites.map((s) => ({
      id: s.id,
      name: s.name,
      address: s.address,
      municipality: s.municipality,
      province: s.province,
      region: s.region,
      registeredOffice: s.registeredOffice,
      storage: s.storage,
      storageCriterion: s.storageCriterion,
      employees: s.employees,
      regime: s.regime,
      regimeLabel: s.regime ? WASTE_REGIME_LABELS[s.regime] : null,
      regimeConfirmedAt: s.regimeConfirmedAt?.toISOString() ?? null,
      notes: s.notes,
      archivedAt: s.archivedAt?.toISOString() ?? null,
      types: s._count.types,
      lastScreening: s.screenings[0] ? screeningView(s.screenings[0], emails, titles) : null,
    })),
    catalog: wasteCatalogFor(module).map((e) => ({ ...e, hazardous: eerHazardous(e.eer) })),
    counts: {
      types: types.length,
      toConfirm: types.filter((t) => !t.eerCode).length,
      partners: partners.length,
      partnerWarnings: partners.filter((p) => partnerWarnings(p, today).length > 0).length,
      openForms: openForms.length,
      overdueForms: openForms.filter((f) => toIsoDate(f.returnDueOn) < today).length,
    },
    rules,
    regions: ITALIAN_REGIONS,
  };
}

export async function listWasteTypes(db: Db, actor: WasteActor): Promise<WasteTypeView[]> {
  await requireWaste(db, actor.orgId);
  const rows = await db.wasteType.findMany({
    where: { orgId: actor.orgId },
    orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { description: 'asc' }],
    include: { site: { select: { name: true } } },
  });
  const emails = await emailsOf(
    db,
    actor,
    rows.map((r) => r.confirmedBy),
  );
  const titles = await titlesOf(
    db,
    actor,
    rows.map((r) => r.analysisDocumentId),
  );
  return rows.map((t) => ({
    id: t.id,
    siteId: t.siteId,
    siteName: t.site?.name ?? null,
    description: t.description,
    origin: t.origin,
    catalogId: t.catalogId,
    catalogNote: WASTE_CATALOG.find((e) => e.id === t.catalogId)?.note ?? null,
    physicalState: t.physicalState,
    physicalStateLabel: t.physicalState ? WASTE_PHYSICAL_STATE_LABELS[t.physicalState] : null,
    proposedEer: t.proposedEer,
    eerCode: t.eerCode,
    hazardous: t.hazardous,
    hazardClasses: t.hazardClasses,
    destinationOp: t.destinationOp,
    analysisDocument: docRef(titles, t.analysisDocumentId),
    analysisOn: isoOrNull(t.analysisOn),
    confirmed: t.eerCode !== null,
    confirmedBy: t.confirmedBy ? (emails.get(t.confirmedBy) ?? null) : null,
    confirmedAt: t.confirmedAt?.toISOString() ?? null,
    confirmNote: t.confirmNote,
    warnings: t.archivedAt ? [] : typeWarnings(t),
    archivedAt: t.archivedAt?.toISOString() ?? null,
  }));
}

export async function listWastePartners(
  db: Db,
  actor: WasteActor,
  now: Date = new Date(),
): Promise<WastePartnerView[]> {
  await requireWaste(db, actor.orgId);
  const today = todayInRome(now);
  const rows = await db.wastePartner.findMany({
    where: { orgId: actor.orgId },
    orderBy: [{ archivedAt: { sort: 'asc', nulls: 'first' } }, { kind: 'asc' }, { name: 'asc' }],
  });
  const titles = await titlesOf(
    db,
    actor,
    rows.map((r) => r.documentId),
  );
  return rows.map((p) => ({
    id: p.id,
    kind: p.kind,
    kindLabel: WASTE_PARTNER_KIND_LABELS[p.kind],
    name: p.name,
    vatNumber: p.vatNumber,
    address: p.address,
    alboNumber: p.alboNumber,
    alboCategories: p.alboCategories,
    alboExpiresOn: isoOrNull(p.alboExpiresOn),
    authorizationNumber: p.authorizationNumber,
    authorizationAuthority: p.authorizationAuthority,
    authorizationExpiresOn: isoOrNull(p.authorizationExpiresOn),
    operations: p.operations,
    acceptedEer: p.acceptedEer,
    agreementNumber: p.agreementNumber,
    agreementExpiresOn: isoOrNull(p.agreementExpiresOn),
    document: docRef(titles, p.documentId),
    notes: p.notes,
    warnings: p.archivedAt ? [] : partnerWarnings(p, today),
    archivedAt: p.archivedAt?.toISOString() ?? null,
  }));
}

export async function listScreenings(
  db: Db,
  actor: WasteActor,
  siteId: string,
): Promise<ScreeningView[]> {
  await requireWaste(db, actor.orgId);
  await siteOf(db, actor, siteId);
  const rows = await db.wasteScreening.findMany({
    where: { orgId: actor.orgId, siteId },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  const emails = await emailsOf(
    db,
    actor,
    rows.flatMap((s) => [s.createdBy, s.confirmedBy]),
  );
  const titles = await titlesOf(
    db,
    actor,
    rows.map((s) => s.confirmDocumentId),
  );
  return rows.map((s) => screeningView(s, emails, titles));
}

// --- the profile --------------------------------------------------------------------------------

export type WasteProfileInput = {
  answers?: Record<string, unknown>;
  rentriNumber?: string | null;
  rentriRegisteredOn?: string | null;
  rentriCancelledOn?: string | null;
  managedBy?: string | null;
  annualFee?: string | number | null;
  feePaidOn?: string | null;
  registrationDocumentId?: string | null;
  notes?: string | null;
};

export async function saveWasteProfile(
  db: Db,
  actor: WasteActor,
  input: WasteProfileInput,
): Promise<{ updatedAt: string }> {
  await requireWaste(db, actor.orgId);
  const answers = parseFacts(input.answers ?? {}, WASTE_ANSWER_FACTS);
  const registeredOn = dayOf(input.rentriRegisteredOn, 'Data di iscrizione');
  const cancelledOn = dayOf(input.rentriCancelledOn, 'Data di cancellazione');
  if (registeredOn && cancelledOn && cancelledOn < registeredOn) {
    throw new WasteError('La cancellazione viene prima dell’iscrizione');
  }
  const rentriNumber = textOf(input.rentriNumber, 'Numero di iscrizione', 60);
  if ((registeredOn || cancelledOn) && !rentriNumber) {
    throw new WasteError('Scrivi il numero di iscrizione al RENTRI');
  }
  return db.$transaction(async (tx) => {
    const data = {
      answers: answers as Prisma.InputJsonValue,
      rentriNumber,
      rentriRegisteredOn: registeredOn,
      rentriCancelledOn: cancelledOn,
      managedBy: textOf(input.managedBy, 'Chi gestisce l’iscrizione', 200),
      annualFee: amountOf(input.annualFee),
      feePaidOn: dayOf(input.feePaidOn, 'Data di pagamento del contributo'),
      registrationDocumentId: await documentOf(tx, actor, input.registrationDocumentId),
      notes: textOf(input.notes, 'Note', MAX_NOTE),
      updatedBy: actor.userId,
    };
    const row = await tx.wasteProfile.upsert({
      where: { orgId: actor.orgId },
      create: { ...data, orgId: actor.orgId },
      update: data,
    });
    await audit(tx, actor, 'WASTE_PROFILE_SAVED', {
      registered: Boolean(rentriNumber && !cancelledOn),
    });
    return { updatedAt: row.updatedAt.toISOString() };
  });
}

// --- the sites ----------------------------------------------------------------------------------

export type WasteSiteInput = {
  name?: string;
  address?: string | null;
  municipality?: string | null;
  province?: string | null;
  region?: string | null;
  registeredOffice?: boolean;
  storage?: string | null;
  storageCriterion?: string | null;
  employees?: number | null;
  notes?: string | null;
};

const STORAGE_CRITERIA = ['TIME', 'QUANTITY'];

function siteData(input: WasteSiteInput) {
  const region = textOf(input.region, 'Regione', 40);
  if (region && !isItalianRegion(region)) throw new WasteError('Regione sconosciuta');
  const province = textOf(input.province, 'Provincia', 2)?.toUpperCase() ?? null;
  if (province && !/^[A-Z]{2}$/.test(province))
    throw new WasteError('Provincia: sigla di 2 lettere');
  const criterion = textOf(input.storageCriterion, 'Criterio del deposito', 20);
  if (criterion && !STORAGE_CRITERIA.includes(criterion)) {
    throw new WasteError('Criterio del deposito non valido');
  }
  const employees = input.employees ?? null;
  if (
    employees !== null &&
    (!Number.isInteger(employees) || employees < 0 || employees > 100_000)
  ) {
    throw new WasteError('Addetti: numero non valido');
  }
  return {
    name: requiredText(input.name, 'Nome della sede'),
    address: textOf(input.address, 'Indirizzo'),
    municipality: textOf(input.municipality, 'Comune', 120),
    province,
    region,
    registeredOffice: input.registeredOffice ?? false,
    storage: textOf(input.storage, 'Deposito', MAX_NOTE),
    storageCriterion: criterion,
    employees,
    notes: textOf(input.notes, 'Note', MAX_NOTE),
  };
}

async function siteOf(db: PrismaLike, actor: WasteActor, id: string) {
  const site = await db.wasteSite.findFirst({ where: { id, orgId: actor.orgId } });
  if (!site) throw new WasteError('Sede non trovata', 404, 'WASTE_SITE_NOT_FOUND');
  return site;
}

export async function createWasteSite(
  db: Db,
  actor: WasteActor,
  input: WasteSiteInput,
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  const data = siteData(input);
  return db.$transaction(async (tx) => {
    const site = await tx.wasteSite.create({
      data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
    });
    await audit(tx, actor, 'WASTE_SITE_CREATED', { siteId: site.id, name: site.name });
    return { id: site.id };
  });
}

export async function updateWasteSite(
  db: Db,
  actor: WasteActor,
  id: string,
  input: WasteSiteInput,
  now: Date = new Date(),
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  const data = siteData(input);
  return db.$transaction(async (tx) => {
    const site = await siteOf(tx, actor, id);
    if (site.archivedAt) throw new WasteError('La sede è archiviata', 409, 'WASTE_ARCHIVED');
    await tx.wasteSite.update({ where: { id }, data });
    // Fase 7B-2: the storage deadline follows the criterion of the site.
    await refreshSite(tx, actor, id, now);
    await audit(tx, actor, 'WASTE_SITE_UPDATED', { siteId: id, name: data.name });
    return { id };
  });
}

export async function archiveWasteSite(
  db: Db,
  actor: WasteActor,
  id: string,
  now: Date = new Date(),
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  return db.$transaction(async (tx) => {
    const site = await siteOf(tx, actor, id);
    if (site.archivedAt) throw new WasteError('La sede è già archiviata', 409, 'WASTE_ARCHIVED');
    await tx.wasteSite.update({ where: { id }, data: { archivedAt: now } });
    await refreshSite(tx, actor, id, now);
    await audit(tx, actor, 'WASTE_SITE_ARCHIVED', { siteId: id, name: site.name });
    return { id };
  });
}

// --- the waste types ----------------------------------------------------------------------------

export type WasteTypeInput = {
  siteId?: string | null;
  description?: string;
  origin?: string | null;
  catalogId?: string | null;
  physicalState?: WastePhysicalState | null;
  proposedEer?: string | null;
  destinationOp?: string | null;
  hazardClasses?: string[];
  analysisDocumentId?: string | null;
  analysisOn?: string | null;
};

const PHYSICAL_STATES = Object.keys(WASTE_PHYSICAL_STATE_LABELS);

async function typeData(tx: PrismaTx, actor: WasteActor, input: WasteTypeInput, module: string) {
  const catalog = input.catalogId ? WASTE_CATALOG.find((e) => e.id === input.catalogId) : null;
  if (input.catalogId && (!catalog || !(catalog.modules as readonly string[]).includes(module))) {
    throw new WasteError('Rifiuto tipico non trovato');
  }
  let siteId: string | null = null;
  if (input.siteId) {
    const site = await siteOf(tx, actor, input.siteId);
    if (site.archivedAt) throw new WasteError('La sede è archiviata', 409, 'WASTE_ARCHIVED');
    siteId = site.id;
  }
  const physicalState = input.physicalState ?? catalog?.physicalState ?? null;
  if (physicalState && !PHYSICAL_STATES.includes(physicalState)) {
    throw new WasteError('Stato fisico non valido');
  }
  const rawEer = input.proposedEer ?? catalog?.eer ?? null;
  const proposedEer = rawEer ? normalizeEer(rawEer) : null;
  if (rawEer && !proposedEer)
    throw new WasteError('Codice EER non valido (6 cifre, «*» se pericoloso)');
  const destination = codesOf(
    input.destinationOp ? [input.destinationOp] : [],
    OPERATION,
    'Operazione di destino',
  );
  return {
    siteId,
    description: requiredText(input.description ?? catalog?.label, 'Descrizione del rifiuto'),
    origin: textOf(input.origin, 'Attività di origine'),
    catalogId: catalog?.id ?? null,
    physicalState: physicalState,
    proposedEer,
    destinationOp: destination[0] ?? null,
    hazardClasses: codesOf(input.hazardClasses, HAZARD_CLASS, 'Caratteristiche di pericolo'),
    analysisDocumentId: await documentOf(tx, actor, input.analysisDocumentId),
    analysisOn: dayOf(input.analysisOn, 'Data dell’analisi'),
  };
}

async function typeOf(db: PrismaLike, actor: WasteActor, id: string) {
  const t = await db.wasteType.findFirst({ where: { id, orgId: actor.orgId } });
  if (!t) throw new WasteError('Tipologia non trovata', 404, 'WASTE_TYPE_NOT_FOUND');
  return t;
}

export async function createWasteType(
  db: Db,
  actor: WasteActor,
  input: WasteTypeInput,
): Promise<{ id: string }> {
  const { module } = await requireWaste(db, actor.orgId);
  return db.$transaction(async (tx) => {
    const data = await typeData(tx, actor, input, module);
    const t = await tx.wasteType.create({
      data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
    });
    await audit(tx, actor, 'WASTE_TYPE_CREATED', {
      typeId: t.id,
      description: t.description,
      proposedEer: t.proposedEer,
    });
    return { id: t.id };
  });
}

/**
 * Changing what the waste is (its proposed code, its state, where it comes from) takes away the
 * confirmation: a person confirms again.
 */
export async function updateWasteType(
  db: Db,
  actor: WasteActor,
  id: string,
  input: WasteTypeInput,
): Promise<{ id: string; confirmationRemoved: boolean }> {
  const { module } = await requireWaste(db, actor.orgId);
  return db.$transaction(async (tx) => {
    const before = await typeOf(tx, actor, id);
    if (before.archivedAt) throw new WasteError('La tipologia è archiviata', 409, 'WASTE_ARCHIVED');
    const data = await typeData(tx, actor, { ...input, catalogId: before.catalogId }, module);
    const changed =
      data.proposedEer !== before.proposedEer ||
      data.physicalState !== before.physicalState ||
      data.description !== before.description ||
      data.origin !== before.origin;
    const confirmationRemoved = changed && before.eerCode !== null;
    await tx.wasteType.update({
      where: { id },
      data: {
        ...data,
        ...(confirmationRemoved
          ? {
              eerCode: null,
              hazardous: null,
              confirmedBy: null,
              confirmedAt: null,
              confirmNote: null,
            }
          : {}),
      },
    });
    await audit(tx, actor, 'WASTE_TYPE_UPDATED', {
      typeId: id,
      description: data.description,
      confirmationRemoved,
    });
    return { id, confirmationRemoved };
  });
}

export type ConfirmTypeInput = {
  eerCode?: string;
  hazardClasses?: string[];
  note?: string;
  analysisDocumentId?: string | null;
  analysisOn?: string | null;
};

/** A person confirms the EER code (the «*» says whether it is hazardous), with a reason. */
export async function confirmWasteType(
  db: Db,
  actor: WasteActor,
  id: string,
  input: ConfirmTypeInput,
  now: Date = new Date(),
): Promise<{ id: string; hazardous: boolean }> {
  await requireWaste(db, actor.orgId);
  const code = normalizeEer(input.eerCode ?? '');
  if (!code) throw new WasteError('Codice EER non valido (6 cifre, «*» se pericoloso)');
  const note = textOf(input.note, 'Motivo della conferma', MAX_NOTE);
  if (!note || note.length < 3) {
    throw new WasteError('Scrivi su che cosa si basa la conferma (analisi, scheda di sicurezza…)');
  }
  const hazardous = eerHazardous(code);
  const classes = codesOf(input.hazardClasses, HAZARD_CLASS, 'Caratteristiche di pericolo');
  if (!hazardous && classes.length > 0) {
    throw new WasteError('Un codice non pericoloso non ha caratteristiche di pericolo');
  }
  return db.$transaction(async (tx) => {
    const t = await typeOf(tx, actor, id);
    if (t.archivedAt) throw new WasteError('La tipologia è archiviata', 409, 'WASTE_ARCHIVED');
    const analysisId =
      input.analysisDocumentId === undefined
        ? t.analysisDocumentId
        : await documentOf(tx, actor, input.analysisDocumentId);
    await tx.wasteType.update({
      where: { id },
      data: {
        eerCode: code,
        proposedEer: t.proposedEer ?? code,
        hazardous,
        hazardClasses: classes,
        analysisDocumentId: analysisId,
        analysisOn:
          input.analysisOn === undefined
            ? t.analysisOn
            : dayOf(input.analysisOn, 'Data dell’analisi'),
        confirmedBy: actor.userId,
        confirmedAt: now,
        confirmNote: note,
      },
    });
    await audit(tx, actor, 'WASTE_TYPE_CONFIRMED', {
      typeId: id,
      eerCode: code,
      proposedEer: t.proposedEer,
      differsFromProposal: t.proposedEer !== null && t.proposedEer !== code,
    });
    return { id, hazardous };
  });
}

export async function archiveWasteType(
  db: Db,
  actor: WasteActor,
  id: string,
  now: Date = new Date(),
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  return db.$transaction(async (tx) => {
    const t = await typeOf(tx, actor, id);
    if (t.archivedAt) throw new WasteError('La tipologia è già archiviata', 409, 'WASTE_ARCHIVED');
    await tx.wasteType.update({ where: { id }, data: { archivedAt: now } });
    await audit(tx, actor, 'WASTE_TYPE_ARCHIVED', { typeId: id, description: t.description });
    return { id };
  });
}

// --- transporters, plants, circuits -------------------------------------------------------------

export type WastePartnerInput = {
  kind?: WastePartnerKind;
  name?: string;
  vatNumber?: string | null;
  address?: string | null;
  alboNumber?: string | null;
  alboCategories?: string[];
  alboExpiresOn?: string | null;
  authorizationNumber?: string | null;
  authorizationAuthority?: string | null;
  authorizationExpiresOn?: string | null;
  operations?: string[];
  acceptedEer?: string[];
  agreementNumber?: string | null;
  agreementExpiresOn?: string | null;
  documentId?: string | null;
  notes?: string | null;
};

const PARTNER_KINDS = Object.keys(WASTE_PARTNER_KIND_LABELS);
/** Categories of the Albo gestori ambientali (1–10, with letters, and 2-bis for own transport). */
const ALBO_CATEGORY = /^(2-BIS|(10|[1-9])[A-F]?)$/;

async function partnerData(tx: PrismaTx, actor: WasteActor, input: WastePartnerInput) {
  if (!input.kind || !PARTNER_KINDS.includes(input.kind)) {
    throw new WasteError('Scegli il tipo di soggetto');
  }
  const vat = textOf(input.vatNumber, 'Partita IVA', 16)?.replace(/\s/g, '').toUpperCase() ?? null;
  if (vat && !/^(IT)?\d{11}$|^[A-Z0-9]{11,16}$/.test(vat)) {
    throw new WasteError('Partita IVA o codice fiscale non valido');
  }
  return {
    kind: input.kind,
    name: requiredText(input.name, 'Nome o ragione sociale'),
    vatNumber: vat,
    address: textOf(input.address, 'Indirizzo'),
    alboNumber: textOf(input.alboNumber, 'Numero di iscrizione all’Albo', 60),
    alboCategories: codesOf(input.alboCategories, ALBO_CATEGORY, 'Categorie dell’Albo'),
    alboExpiresOn: dayOf(input.alboExpiresOn, 'Scadenza dell’iscrizione all’Albo'),
    authorizationNumber: textOf(input.authorizationNumber, 'Numero di autorizzazione', 120),
    authorizationAuthority: textOf(input.authorizationAuthority, 'Ente che autorizza', 200),
    authorizationExpiresOn: dayOf(input.authorizationExpiresOn, 'Scadenza dell’autorizzazione'),
    operations: codesOf(input.operations, OPERATION, 'Operazioni (R/D)'),
    acceptedEer: eerList(input.acceptedEer),
    agreementNumber: textOf(input.agreementNumber, 'Convenzione', 120),
    agreementExpiresOn: dayOf(input.agreementExpiresOn, 'Scadenza della convenzione'),
    documentId: await documentOf(tx, actor, input.documentId),
    notes: textOf(input.notes, 'Note', MAX_NOTE),
  };
}

async function partnerOf(db: PrismaLike, actor: WasteActor, id: string) {
  const p = await db.wastePartner.findFirst({ where: { id, orgId: actor.orgId } });
  if (!p) throw new WasteError('Soggetto non trovato', 404, 'WASTE_PARTNER_NOT_FOUND');
  return p;
}

export async function createWastePartner(
  db: Db,
  actor: WasteActor,
  input: WastePartnerInput,
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  return db.$transaction(async (tx) => {
    const data = await partnerData(tx, actor, input);
    const p = await tx.wastePartner.create({
      data: { ...data, orgId: actor.orgId, createdBy: actor.userId },
    });
    await syncPartnerDeadline(tx, actor, p, new Date());
    await audit(tx, actor, 'WASTE_PARTNER_CREATED', {
      partnerId: p.id,
      kind: p.kind,
      name: p.name,
    });
    return { id: p.id };
  });
}

export async function updateWastePartner(
  db: Db,
  actor: WasteActor,
  id: string,
  input: WastePartnerInput,
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  return db.$transaction(async (tx) => {
    const before = await partnerOf(tx, actor, id);
    if (before.archivedAt) throw new WasteError('Il soggetto è archiviato', 409, 'WASTE_ARCHIVED');
    const data = await partnerData(tx, actor, input);
    const p = await tx.wastePartner.update({ where: { id }, data });
    await syncPartnerDeadline(tx, actor, p, new Date());
    await audit(tx, actor, 'WASTE_PARTNER_UPDATED', { partnerId: id, name: data.name });
    return { id };
  });
}

export async function archiveWastePartner(
  db: Db,
  actor: WasteActor,
  id: string,
  now: Date = new Date(),
): Promise<{ id: string }> {
  await requireWaste(db, actor.orgId);
  return db.$transaction(async (tx) => {
    const p = await partnerOf(tx, actor, id);
    if (p.archivedAt) throw new WasteError('Il soggetto è già archiviato', 409, 'WASTE_ARCHIVED');
    const archived = await tx.wastePartner.update({ where: { id }, data: { archivedAt: now } });
    await syncPartnerDeadline(tx, actor, archived, now);
    await audit(tx, actor, 'WASTE_PARTNER_ARCHIVED', { partnerId: id, name: p.name });
    return { id };
  });
}

// --- the screening ------------------------------------------------------------------------------

/** The facts of a site: the answers of the company, the site and its confirmed types. */
export async function siteFacts(db: PrismaLike, orgId: string, siteId: string): Promise<Facts> {
  const [profile, site, types] = await Promise.all([
    db.wasteProfile.findUnique({ where: { orgId }, select: { answers: true } }),
    db.wasteSite.findFirst({ where: { id: siteId, orgId } }),
    db.wasteType.findMany({
      where: { orgId, siteId, archivedAt: null, eerCode: { not: null } },
      select: { eerCode: true, hazardous: true },
    }),
  ]);
  if (!site) throw new WasteError('Sede non trovata', 404, 'WASTE_SITE_NOT_FOUND');
  // Saved answers are checked again: a question taken away is simply not used.
  const known = new Set(WASTE_FACTS.map((f) => f.id));
  const answers = Object.fromEntries(
    Object.entries((profile?.answers as Record<string, unknown> | null) ?? {}).filter(([k]) =>
      known.has(k),
    ),
  );
  const facts: Facts = { ...parseFacts(answers, WASTE_ANSWER_FACTS) };
  if (site.region && isItalianRegion(site.region)) facts['company.region'] = site.region;
  if (site.employees !== null) facts['site.employees'] = site.employees;
  const hazardous = types.filter((t) => t.hazardous).length;
  if (types.length > 0) {
    facts['types.hazardous'] = hazardous;
    facts['types.codes'] = [...new Set(types.map((t) => t.eerCode as string))];
  }
  // A confirmed hazardous code says more than the answer of the company.
  if (hazardous > 0) facts['waste.hazardous'] = true;
  return facts;
}

function suggest(results: ScreeningResult[]): { regime: WasteRegime; reason: string } {
  const of = (scope: PacRuleScope) => results.filter((r) => r.scope === scope);
  const registration = of('WASTE_REGISTRATION');
  if (registration.length === 0) {
    return {
      regime: 'TO_VERIFY',
      reason:
        'Nessuna regola pubblicata sull’iscrizione al RENTRI: serve la verifica di una persona.',
    };
  }
  const applies = registration.find((r) => r.outcome === 'APPLIES');
  if (applies) {
    return {
      regime: 'RENTRI_REGISTERED',
      reason: `Probabilmente obbligata all’iscrizione: «${applies.title}».`,
    };
  }
  const unknown = registration.filter((r) => r.outcome === 'TO_VERIFY');
  if (unknown.length > 0) {
    const missing = [...new Set(unknown.flatMap((r) => r.missing))];
    return {
      regime: 'TO_VERIFY',
      reason: missing.length
        ? `Da verificare: mancano ${missing.map((m) => `«${m}»`).join(', ')}.`
        : `Da verificare: «${unknown[0].title}» non è confermata.`,
    };
  }
  const fir = of('WASTE_FIR');
  const firApplies = fir.find((r) => r.outcome === 'APPLIES');
  if (firApplies) {
    return {
      regime: 'NOT_REGISTERED',
      reason: `Probabilmente esclusa dall’iscrizione, ma il FIR resta: «${firApplies.title}».`,
    };
  }
  if (fir.length > 0 && fir.every((r) => r.outcome === 'NOT_APPLICABLE')) {
    return {
      regime: 'EXCLUDED',
      reason: 'Probabilmente esclusa dall’iscrizione e dal FIR digitale: conserva i documenti.',
    };
  }
  return {
    regime: 'TO_VERIFY',
    reason: 'Probabilmente esclusa dall’iscrizione; il formulario (FIR) è da verificare.',
  };
}

/**
 * Screens a site against the published rules on waste and keeps what came out (never changed). A
 * suggestion: the regime of the site changes only when a person confirms it.
 */
export async function screenSite(
  db: Db,
  actor: WasteActor,
  siteId: string,
  now: Date = new Date(),
): Promise<ScreeningView> {
  await requireWaste(db, actor.orgId);
  const day = todayInRome(now);
  return db.$transaction(async (tx) => {
    const site = await siteOf(tx, actor, siteId);
    if (site.archivedAt) throw new WasteError('La sede è archiviata', 409, 'WASTE_ARCHIVED');
    const facts = await siteFacts(tx, actor.orgId, siteId);
    const versions = await tx.pacRuleVersion.findMany({
      where: { state: 'PUBLISHED', rule: { domain: 'WASTE' } },
      include: { rule: { select: { code: true } } },
      orderBy: { rule: { code: 'asc' } },
    });
    const results: ScreeningResult[] = versions.map((v) => {
      const r = evaluateRule(contentOf(v, 'WASTE'), facts, day);
      return {
        code: v.rule.code,
        versionId: v.id,
        version: v.version,
        title: v.title,
        scope: v.scope,
        scopeLabel: PAC_RULE_SCOPE_LABELS[v.scope],
        outcome: r.outcome,
        outcomeLabel: PAC_OUTCOME_LABELS[r.outcome],
        reasons: r.reasons,
        missing: r.missing,
        sources: ((v.sources as Array<{ url: string | null; reference: string | null }>) ?? []).map(
          (s) => ({ url: s.url ?? null, reference: s.reference ?? null }),
        ),
      };
    });
    const { regime, reason } = suggest(results);
    const row = await tx.wasteScreening.create({
      data: {
        orgId: actor.orgId,
        siteId,
        facts: facts,
        results: results,
        suggested: regime,
        suggestedReason: reason,
        createdBy: actor.userId,
        createdAt: now,
      },
    });
    await audit(tx, actor, 'WASTE_SCREENING_RUN', {
      siteId,
      screeningId: row.id,
      suggested: regime,
      rules: results.length,
    });
    const emails = await emailsOf(tx, actor, [actor.userId]);
    return screeningView(row, emails, new Map());
  });
}

export type ConfirmScreeningInput = {
  regime?: WasteRegime;
  note?: string;
  documentId?: string | null;
};

const REGIMES = Object.keys(WASTE_REGIME_LABELS);

/**
 * A person confirms the regime of the site, the suggested one or another, with a note (and a
 * document when there is one). Only the latest screening of the site, once.
 */
export async function confirmScreening(
  db: Db,
  actor: WasteActor,
  screeningId: string,
  input: ConfirmScreeningInput,
  now: Date = new Date(),
): Promise<{ id: string; regime: WasteRegime }> {
  await requireWaste(db, actor.orgId);
  if (!input.regime || !REGIMES.includes(input.regime)) {
    throw new WasteError('Scegli il regime della sede');
  }
  const regime = input.regime;
  const note = textOf(input.note, 'Nota della conferma', MAX_NOTE);
  if (!note || note.length < 3) {
    throw new WasteError('Scrivi su che cosa si basa la conferma');
  }
  return db.$transaction(async (tx) => {
    const s = await tx.wasteScreening.findFirst({ where: { id: screeningId, orgId: actor.orgId } });
    if (!s) throw new WasteError('Verifica non trovata', 404, 'WASTE_SCREENING_NOT_FOUND');
    await tx.$queryRaw`SELECT id FROM waste_site WHERE id = ${s.siteId}::uuid FOR UPDATE`;
    if (s.confirmed)
      throw new WasteError('Questa verifica è già confermata', 409, 'WASTE_CONFIRMED');
    const latest = await tx.wasteScreening.findFirst({
      where: { siteId: s.siteId },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (latest?.id !== s.id) {
      throw new WasteError(
        'C’è una verifica più recente: conferma quella',
        409,
        'WASTE_SCREENING_OLD',
      );
    }
    const documentId = await documentOf(tx, actor, input.documentId);
    await tx.wasteScreening.update({
      where: { id: s.id },
      data: {
        confirmed: regime,
        confirmNote: note,
        confirmDocumentId: documentId,
        confirmedBy: actor.userId,
        confirmedAt: now,
      },
    });
    await tx.wasteSite.update({
      where: { id: s.siteId },
      data: { regime, regimeConfirmedAt: now },
    });
    // Fase 7B-2: the yearly deadlines of the published rules that apply (MUD, RENTRI fee…).
    const obligations = await syncObligations(
      tx,
      actor,
      (s.results as Array<{ versionId: string; outcome: string }>) ?? [],
      todayInRome(now),
      now,
    );
    await audit(tx, actor, 'WASTE_REGIME_CONFIRMED', {
      siteId: s.siteId,
      screeningId: s.id,
      suggested: s.suggested,
      confirmed: regime,
      differsFromSuggestion: regime !== s.suggested,
      obligations,
    });
    return { id: s.id, regime };
  });
}
