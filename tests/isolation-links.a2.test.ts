/**
 * A2-2: nobody ties the object of another organization to their own, nor learns from the refusal
 * that it exists. Every field of every request that names an object is found by asking the server
 * which fields it reads; the administrator of another organization, then the delegate, writes there
 * the id of somebody else. The answer must be the one given for an id that does not exist, while
 * the same request with an id of their own goes further. A new field nobody described here fails.
 */
import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { UserRepository } from '../src/data/repositories/user.repository.js';

import { fileOf, OWNER } from './helpers/filled-organization.js';
import { fieldsOf } from './helpers/request-writer.js';
import {
  addressOf,
  extraOf,
  FIELDS,
  PLAIN,
  turnOf,
  twoOrganizations,
  withoutGrant,
} from './helpers/two-organizations.js';

import type { Pair, Route, Side } from './helpers/two-organizations.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;
type Json = Record<string, unknown>;

/** The object a field names, where the word is not among the ones of the first test. */
const NAMED: Record<string, string> = {
  person: 'user',
  assignedTo: 'user',
  userId: 'colleague',
  responsibleUserId: 'user',
  registrationDocumentId: 'company_document',
  analysisDocumentId: 'company_document',
  invoiceDocumentId: 'company_document',
  paymentDocumentId: 'company_document',
  dueDocumentId: 'company_document',
  outcomeDocumentId: 'company_document',
  transporterId: 'waste_partner',
  intermediaryId: 'intermediary',
  plantId: 'plant',
  partnerId: 'circuit',
  sourceLotId: 'second_lot',
  viaLotId: 'food_lot',
  blockLotIds: 'food_lot',
  fromVesselId: 'wine_vessel',
  toVesselId: 'second_vessel',
  grapesProductId: 'wine_product',
  fieldPlotId: 'field_plot',
  haccpEstablishmentId: 'food_establishment',
  perceptionDraftId: 'perception_draft',
  creditOfId: 'second_invoice',
  packageId: 'pac_package',
  inspectionId: 'pac_inspection',
  plotIds: 'field_plot',
  parcelIds: 'land_parcel',
  itemIds: 'pac_checklist_item',
  licenseRecordId: 'license',
  operatorId: 'field_operator',
  equipmentId: 'field_equipment',
  orgIds: 'member_organization',
};

/** Fields inside a choice or a free content: the server does not say them, they are written here. */
const INSIDE: Record<string, string[]> = {
  'POST /upload-links': ['target.practiceId', 'target.recordId'],
  'POST /documents/:id/sort': ['practiceId', 'recordId'],
  'POST /network/communications': ['recipients.orgIds.0'],
  'POST /sector/:feature/records': RECORD_FIELDS(),
  'POST /miniapp/sector/:feature/records': RECORD_FIELDS(),
  'POST /mobile/sector/:feature/records': RECORD_FIELDS(),
  'PATCH /sector/:feature/records/:id': RECORD_FIELDS(),
  'PATCH /miniapp/sector/:feature/records/:id': RECORD_FIELDS(),
  'PATCH /mobile/sector/:feature/records/:id': RECORD_FIELDS(),
};
function RECORD_FIELDS() {
  return ['plotId', 'productId', 'operatorId', 'equipmentId'].map((f) => `data.${f}`);
}

const TREATMENT = { date: '2026-06-02', plot: 'Prova', crop: 'Prova', product: 'Prova' };
const RECORD = { kind: 'treatment', data: TREATMENT };
const CELLAR = { occurredOn: '2026-06-02', liters: '1', counterpartyName: 'Prova' };
const BOUGHT = {
  ...CELLAR,
  kind: 'PURCHASE_IN',
  documentType: 'DDT',
  documentNumber: '1',
  productId: '@wine',
};
const MOVED = { ...CELLAR, kind: 'TRANSFER', fromVesselId: '@wine_vessel', productId: '@wine' };
const GRAPES = { kg: '1', grapesProductId: '@wine_product', productId: '@wine' };
const DEGREES = { minValue: '0', unit: '°C', establishmentId: '@food_establishment' };
const DUE = { dueDate: '2099-01-01', dueSource: 'Prova' };
/** What a route, or one field of it, needs before it looks at the object. */
const NEEDS: Record<string, Json> = {
  'PUT /food-safety/points/:id': { ...DEGREES, reason: 'Prova' },
  'POST /food-safety/points': DEGREES,
  'POST /food-safety/readings lotId': { value: '1' },
  'POST /food-safety/lots/:id/inputs sourceLotId': { kind: 'LOT', quantity: '1' },
  'POST /food-safety/lots/:id/inputs documentId': { supplierName: 'Prova' },
  'POST /food-safety/lots/:id/outputs': { customerName: 'Prova' },
  'PUT /waste/types/:id': { description: 'Prova' },
  'POST /waste/types': { description: 'Prova' },
  'POST /waste/register': { movement: 'LOAD', unit: 'KG' },
  'POST /waste/forms': {
    unit: 'KG',
    destinationOp: 'R13',
    number: '@new',
    transporterId: '@waste_partner',
    plantId: '@plant',
    acceptWarnings: true,
  },
  'POST /waste/deliveries': { unit: 'KG', partnerId: '@circuit' },
  'PATCH /pac/anomaly-cases/:id dueDocumentId': DUE,
  'POST /pac/campaigns/:id/anomalies dueDocumentId': DUE,
  'POST /pac/campaigns/:id/state': { to: 'DELIVERED' },
  'POST /grant-applications': { callId: '@second_call' },
  'POST /grant-applications/:applicationId/state': {
    to: 'ADMITTED',
    date: '2026-06-02',
    admittedAmount: '1',
  },
  'PUT /excise/invoices/:id creditOfId': { kind: 'CREDIT_NOTE' },
  'POST /winery/wineries/:id/opening-stocks': { productId: '@wine' },
  'POST /winery/wineries/:id/operations vesselId': BOUGHT,
  'POST /winery/wineries/:id/operations productId': BOUGHT,
  'POST /winery/wineries/:id/operations documentId': BOUGHT,
  'POST /winery/wineries/:id/operations fromVesselId': { ...MOVED, toVesselId: '@second_vessel' },
  'POST /winery/wineries/:id/operations toVesselId': MOVED,
  'POST /winery/wineries/:id/operations grapesProductId': { ...GRAPES, kind: 'GRAPES_IN' },
  'POST /winery/wineries/:id/operations fieldPlotId': { ...GRAPES, kind: 'GRAPES_IN' },
  'POST /winery/wineries/:id/operations sources.0.vesselId': {
    ...CELLAR,
    kind: 'BLEND',
    toVesselId: '@second_vessel',
    productId: '@wine',
  },
  'POST /winery/wineries/:id/operations targets.0.vesselId': { ...GRAPES, kind: 'VINIFICATION' },
  'POST /winery/wineries/:id/operations haccpEstablishmentId': {
    ...CELLAR,
    kind: 'BOTTLING',
    vesselId: '@wine_vessel',
    productId: '@wine',
    containers: 1,
    containerLiters: '1',
    lotCode: 'L1',
    acceptWarnings: true,
  },
  'POST /sector/:feature/records': RECORD,
  'POST /miniapp/sector/:feature/records': RECORD,
  'POST /mobile/sector/:feature/records': RECORD,
  'PATCH /sector/:feature/records/:id': { data: TREATMENT, reason: 'Prova' },
  'PATCH /miniapp/sector/:feature/records/:id': { data: TREATMENT, reason: 'Prova' },
  'PATCH /mobile/sector/:feature/records/:id': { data: TREATMENT, reason: 'Prova' },
  'POST /documents/:id/sort practiceId': { kind: 'practice' },
  'POST /documents/:id/sort recordId': { kind: 'record', feature: 'field_book' },
  'POST /upload-links target.practiceId': { target: { kind: 'practice' } },
  'POST /upload-links target.recordId': { target: { kind: 'record', feature: 'field_book' } },
  'GET /upload-links recordId': { feature: 'field_book', practiceId: undefined },
};
/** Another object in the address than the one of the first test. */
const ADDRESSED: Record<string, [param: string, object: string]> = {
  'POST /members/:userId/custom-role': ['userId', 'colleague'],
};

/** Free contents and choices: the ids they may hold are in INSIDE, or they hold none. */
const LOOKED_INSIDE = new Set([
  'data',
  'data.fields',
  'fields',
  'answers',
  'permissions',
  'kind',
  'target.kind',
]);

/** The state the objects must be in, set again before each try of the route ($1: who tries). */
const APPLIED = "UPDATE grant_application SET state = 'SUBMITTED' WHERE org_id = $1::uuid";
const OPEN_CAMPAIGN = "UPDATE pac_campaign SET state = 'COLLECTING' WHERE org_id = $1::uuid";
const OPEN_ITEM = 'UPDATE pac_checklist_item SET removed_at = NULL WHERE org_id = $1::uuid';
const STATES: Array<[RegExp, string]> = [
  [/ \/grant-applications\/:applicationId\/(expenses|state)/, APPLIED],
  [
    /^PATCH \/grant-applications\/:applicationId$/,
    "UPDATE grant_application SET state = 'INTEREST' WHERE org_id = $1::uuid",
  ],
  [
    /^POST \/grant-applications$/,
    `DELETE FROM grant_application a USING grant_call_version v
      WHERE v.call_id = a.call_id AND v.title LIKE 'Secondo %' AND a.org_id = $1::uuid`,
  ],
  [/ \/pac\/(?!campaigns\/:id\/state$)/, OPEN_CAMPAIGN],
  [/ \/pac\/(checklist-items|campaigns)\//, OPEN_ITEM],
  [
    / \/pac\/campaigns\/:id\/state$/,
    "UPDATE pac_campaign SET state = 'READY' WHERE org_id = $1::uuid",
  ],
  [
    / \/pac\/corrective-actions\//,
    "UPDATE pac_corrective_action SET status = 'TO_DO', done_on = NULL WHERE org_id = $1::uuid",
  ],
  [
    / \/food-safety\/readings$/,
    "UPDATE food_control_point SET frequency = 'BATCH' WHERE org_id = $1::uuid",
  ],
  [
    / \/food-safety\/establishments\/:id\/plans$/,
    "DELETE FROM food_safety_plan WHERE state = 'DRAFT' AND org_id = $1::uuid",
  ],
  [
    / \/winery\/wineries\/:id\/operations$/,
    "UPDATE winery SET register_start_on = '2026-01-01' WHERE org_id = $1::uuid",
  ],
  [
    / \/documents\/:id\/sort$/,
    "UPDATE company_document SET source = 'email', sorted_at = NULL WHERE org_id = $1::uuid",
  ],
];

/** With a delegation these fields are refused whatever they say. */
const NEVER_BY_DELEGATION = /^\w+ \/grants\/.* (responsibleUserId|assigneeId|perceptionDraftId)$/;

/** Not the id of an object: read by the shared reader of the uploads, or a fixed list. */
const NOT_AN_OBJECT: Array<[RegExp, string]> = [
  [/\/verify requestId$/, 'the file is checked, the field is not read'],
  [
    /\/(documents|documents\/:\w+\/versions|excise\/invoices|records\/:\w+\/attachments|source) requestId$/,
    'read by the shared reader of the uploads: only the files of a practice use it',
  ],
  [
    / (\/grants\/:grantId)?\/waste\/types(\/:id)? catalogId$/,
    'a line of the catalog in the program',
  ],
  [/ \/grants\/:grantId\/pac\/campaigns\/:id\/packages grantId$/, 'the one in the address is used'],
  [/\/recalls(\/:id\/lots)? blockLotIds\.0$/, 'blocks only lots chosen in the same request'],
  [/^PUT .*\/food-safety\/points\/:id establishmentId$/, 'a point never changes establishment'],
  [/^PUT \/grants\/.*\/points\/:id assigneeId$/, 'stays the person the company chose'],
];

/** The routes that keep a file, or look for one by its fingerprint. */
const FILE_ROUTES =
  /\/(verify|documents|documents\/:\w+\/versions|attachments|source|excise\/invoices)$/;

/** What the routes before kept for who tries: the same file twice in one place is refused. */
const FORGET = [
  ['company_document_version', 'org_id'],
  ['practice_attachment', 'tenant_id'],
  ['excise_invoice', 'org_id'],
].map(
  ([table, owner]) =>
    `UPDATE ${table} SET content_hash = encode(sha256(id::text::bytea), 'hex') WHERE ${owner} = $1::uuid`,
);

/** Where the id of somebody else is accepted, or answered in its own way, on purpose. */
const ON_PURPOSE: Record<string, string> = {
  'POST /grants grantee.orgId': 'a delegation is given to another organization, by its code',
  'POST /network/members orgId': 'a network invites another organization, which confirms or not',
};

const at = (path: string, value: unknown): Json => {
  let out = value;
  for (const step of path.split('.').reverse()) out = step === '0' ? [out] : { [step]: out };
  return out as Json;
};
const both = (a: Json, b: Json): Json => {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const had = out[key];
    const inside = [had, value].every((v) => typeof v === 'object' && v && !Array.isArray(v));
    out[key] = inside ? both(had as Json, value as Json) : value;
  }
  return out;
};

/** «@table»: the object of who sends the request; «@new»: never the same; undefined: left out. */
const named = (request: Json, side: Side): Json =>
  Object.fromEntries(
    Object.entries(request)
      .filter(([, value]) => value !== undefined)
      .map(([field, value]) => [
        field,
        value === '@new'
          ? randomUUID().slice(0, 8)
          : typeof value === 'string' && /^@\w/.test(value)
            ? side.rows.get(value.slice(1))?.id
            : value,
      ]),
  );

/** What the setup of the first test does not have. */
async function prepare(prisma: PrismaClient, side: Side): Promise<void> {
  const keep = (name: string, id: string) => {
    side.rows.set(name, { id });
    side.ids.add(id);
  };
  const code = randomUUID().slice(0, 8);
  /** The same row once more, but for what makes it another one. */
  const another = async (table: string, name: string, changes: Json) => {
    const id = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO "${table}" SELECT (json_populate_record(t, $1::json)).* FROM "${table}" t WHERE t.id = $2::uuid`,
      JSON.stringify({ id, ...changes }),
      side.rows.get(table)?.id,
    );
    keep(name, id);
  };
  const colleague = await new UserRepository(prisma).createUser(side.orgId, {
    email: `collega-${code}@a2.local`,
    role: 'OPERATOR',
  });
  keep('colleague', colleague.id);
  const member = side.rows.get('organization_relation')?.child_org_id;
  if (typeof member === 'string') side.rows.set('member_organization', { id: member });
  await another('food_lot', 'second_lot', { code });
  await another('wine_vessel', 'second_vessel', { code });
  await another('wine_product', 'wine', { name: code, category: 'WINE' });
  await another('waste_partner', 'plant', { kind: 'PLANT', name: code });
  await another('waste_partner', 'intermediary', { kind: 'INTERMEDIARY', name: `${code} i` });
  await another('waste_partner', 'circuit', { kind: 'CIRCUIT', name: `${code} c` });
  await another('grant_call', 'second_call', {});
  await another('grant_interest', 'second_interest', {
    call_id: side.rows.get('second_call')?.id,
  });
  await another('grant_call_version', 'second_call_version', {
    call_id: side.rows.get('second_call')?.id,
    title: `Secondo ${code}`,
  });
  const person = side.rows.get('access_grant_beneficiary')?.user_id;
  if (typeof person === 'string') side.rows.set('grant_person', { id: person });
  const friend = side.rows.get('access_grant')?.grantee_org_id;
  const other = await new UserRepository(prisma).createUser(String(friend), {
    email: `collega-delegato-${code}@a2.local`,
    role: 'OPERATOR',
  });
  keep('friend_colleague', other.id);
  await another('excise_invoice', 'second_invoice', {
    content_hash: createHash('sha256').update(code).digest('hex'),
  });
  // Always the latest one of its site.
  await another('waste_screening', 'waste_screening', { created_at: '2098-01-01' });
  await another('sector_record', 'license', {
    feature: 'trade_licenses',
    kind: 'license',
    data: { licenseType: 'plant_protection' },
  });
}

describe.runIf(Boolean(DATABASE_URL))('the ids inside a request (A2-2)', () => {
  let made: Awaited<ReturnType<typeof twoOrganizations>>;
  let before: Array<Record<string, string>>;
  /** Fields with a content nobody looked into: they may name an object. */
  const unknown = new Set<string>();

  beforeAll(async () => {
    made = await twoOrganizations(DATABASE_URL!);
    for (const p of made.pairs)
      for (const s of [p.owner, p.stranger]) await prepare(made.prisma, s);
    before = await Promise.all(made.pairs.map((p) => made.contents(p.owner)));
  }, 180_000);

  afterAll(async () => {
    await made?.close();
  });

  // The person of a delegation is approved and removed by who gave it, the rest is the delegate's.
  const headersOf = (r: Route, p: Pair) =>
    r.url.startsWith('/grants/:') && !/beneficiaries\/(approve|remove)$/.test(r.url)
      ? p.stranger.friend
      : p.stranger.headers;

  /** The fields of a route that name an object; the address does not exist, so nothing happens. */
  const namesIn = async (r: Route): Promise<string[]> => {
    const { app, pairs } = made;
    const asks = r.method === 'GET' || r.method === 'DELETE';
    const nowhere = Object.fromEntries(
      [...r.url.matchAll(/:([a-zA-Z]+)/g)].map(([, name]) => [name, PLAIN[name] ?? randomUUID()]),
    );
    const found = new Set(INSIDE[withoutGrant(r)] ?? []);
    for (const p of pairs) {
      for (const instead of [nowhere, {}]) {
        if (instead !== nowhere && (turnOf(r) > 3 || !r.url.includes('/:'))) continue;
        const fields = await fieldsOf((q) => {
          const { url } = addressOf(r, p.stranger, instead);
          const query = asks
            ? `?${new URLSearchParams(q as Record<string, string>).toString()}`
            : '';
          return app.inject({
            method: r.method,
            url: url + query,
            headers: headersOf(r, p),
            ...(asks ? {} : { payload: q }),
          });
        }, asks);
        const paths = new Set(fields.map((f) => f.path));
        for (const { path, format, expected } of fields) {
          const free =
            expected === 'record' || (expected === 'invalid_union' && /kind$/.test(path));
          if (free && !LOOKED_INSIDE.has(path)) unknown.add(`${made.nameOf(r)} ${path}`);
          const last = path.replace(/\.0$/, '');
          if (!/Ids?$/.test(last) && format !== 'uuid') continue;
          if (paths.has(`${path}.0`) || found.has(`${path}.0`)) continue;
          if ([...found].some((f) => f.endsWith(`.${path}`))) continue;
          found.add(path);
        }
      }
    }
    return [...found].filter(
      (f) => !NOT_AN_OBJECT.some(([not]) => not.test(`${made.nameOf(r)} ${f}`)),
    );
  };

  const objectOf = (r: Route, path: string, side: Side): string | undefined => {
    const name = path.replace(/\.0$/, '').split('.').at(-1) ?? '';
    let table = NAMED[name] ?? FIELDS[name];
    if (name === 'productId') table = r.url.includes('/sector/') ? 'plant_product' : 'wine';
    if (/beneficiaries\/(approve|remove)$/.test(r.url)) table = 'grant_person';
    if (/beneficiaries$/.test(r.url)) table = 'friend_colleague';
    if (name === 'requestId') table = 'document_request';
    if (name === 'recordId') table = 'sector_record';
    const id = side.rows.get(table)?.id;
    return typeof id === 'string' ? id : undefined;
  };

  it('answers as if the object of another organization did not exist', async () => {
    const { prisma, routes, pairs, send, nameOf } = made;
    const wrong: string[] = [];
    const unproven: string[] = [];
    let tried = 0;
    const tryable = routes
      .filter((r) => !r.url.startsWith('/auth/'))
      .sort((a, b) => turnOf(a) - turnOf(b));
    for (const r of tryable) {
      const name = withoutGrant(r);
      for (const path of await namesIn(r)) {
        const label = `${nameOf(r)} ${path}`;
        if (`${name} ${path}` in ON_PURPOSE) continue;
        let reached = false;
        const seen: string[] = [];
        for (const p of pairs) {
          const theirs = objectOf(r, path, p.owner);
          const mine = objectOf(r, path, p.stranger);
          if (!theirs || !mine) {
            if (path !== 'recipients.orgIds.0') wrong.push(`${label}: what object is it?`);
            continue;
          }
          const go = async (id: string) => {
            for (const [routes, sql] of STATES) {
              if (routes.test(name)) await prisma.$executeRawUnsafe(sql, p.stranger.orgId);
            }
            const needs = both(NEEDS[name] ?? {}, NEEDS[`${name} ${path}`] ?? {});
            const start = named(both(both(extraOf(r) ?? {}, needs), at(path, id)), p.stranger);
            const [param, object] = ADDRESSED[name] ?? [];
            const instead = param ? { [param]: String(p.stranger.rows.get(object)?.id) } : {};
            return send(r, p.stranger, p.stranger, headersOf(r, p), start, instead);
          };
          const [none, other] = [await go(randomUUID()), await go(theirs)];
          tried += 1;
          const show = (a: typeof none) => `${a.status} ${a.code} ${a.answer.body.slice(0, 200)}`;
          if (other.status !== none.status || other.code !== none.code || other.status === 500) {
            wrong.push(`${label} (${p.kind}): ${show(other)} but for no object ${show(none)}`);
          }
          if (r.method !== 'GET' && other.status < 400) {
            wrong.push(`${label} (${p.kind}): accepted, ${show(other)}`);
          }
          if (other.answer.body.includes(p.owner.mark)) wrong.push(`${label}: shows it`);
          const own = await go(mine);
          reached ||=
            own.status !== none.status ||
            own.answer.json<{ error?: { message?: string } }>().error?.message !==
              none.answer.json<{ error?: { message?: string } }>().error?.message ||
            (r.method === 'GET' && own.status === 200);
          seen.push(`${p.kind} ${show(own)} to ${JSON.stringify(own.request).slice(0, 300)}`);
          if (reached) break;
        }
        if (!reached && !NEVER_BY_DELEGATION.test(label))
          unproven.push(`${label}: ${seen.join(' | ')}`);
      }
    }
    expect([...unknown]).toEqual([]);
    expect(wrong).toEqual([]);
    // Refused for another reason before looking at the object: it proves nothing.
    expect(unproven).toEqual([]);
    expect(tried).toBeGreaterThan(200);
  }, 900_000);

  it('does not mix the objects of two organizations in one address', async () => {
    const { routes, pairs, send, nameOf } = made;
    const wrong: string[] = [];
    const never: string[] = [];
    let tried = 0;
    for (const r of [...routes].sort((a, b) => turnOf(a) - turnOf(b))) {
      const params = [...r.url.matchAll(/:([a-zA-Z]+)/g)].map((m) => m[1]).filter((n) => !PLAIN[n]);
      if (params.length < 2) continue;
      for (const [index, param] of params.entries()) {
        let open = false;
        for (const p of pairs) {
          const theirs = addressOf(r, p.owner).url.split('/');
          const at = r.url.split('/').indexOf(`:${param}`);
          const go = (id: string) =>
            send(r, p.stranger, p.stranger, headersOf(r, p), extraOf(r), { [param]: id });
          const none = await go(randomUUID());
          // The function is off for this kind of organization: another pair has it.
          if (/_(OFF|PUBLISHER)$/.test(none.code) || /Funzione non/.test(none.answer.body))
            continue;
          const other = await go(theirs[at]);
          open = true;
          tried += 1;
          const same = other.status === none.status && other.code === none.code;
          if (!same || other.status < 400 || other.status === 500) {
            wrong.push(`${nameOf(r)} (${p.kind}, ${index}): ${other.status} ${other.answer.body}`);
          }
          if (other.answer.body.includes(p.owner.mark)) wrong.push(`${nameOf(r)}: shows it`);
          break;
        }
        if (!open) never.push(`${nameOf(r)}: ${param}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(never).toEqual([]);
    expect(tried).toBeGreaterThan(400);
  }, 300_000);

  it('does not say that another organization has the same file', async () => {
    const { prisma, routes, pairs, send, nameOf } = made;
    const wrong: string[] = [];
    let tried = 0;
    const base64 = (text: string) => fileOf(text).toString('base64');
    for (const r of routes) {
      if (r.method === 'GET' || r.method === 'DELETE') continue;
      const name = withoutGrant(r);
      for (const p of pairs) {
        const go = (contentBase64: string) =>
          send(r, p.stranger, p.stranger, headersOf(r, p), {
            ...extraOf(r),
            fileName: 'prova.pdf',
            contentBase64,
          });
        if (!FILE_ROUTES.test(name)) continue;
        // The files of the setup hold only the mark of their organization.
        for (const sql of FORGET) await prisma.$executeRawUnsafe(sql, p.stranger.orgId);
        const [none, same] = [await go(base64(randomUUID())), await go(base64(p.owner.mark))];
        tried += 1;
        if (none.status !== same.status || none.code !== same.code)
          wrong.push(`${nameOf(r)} (${p.kind}): ${same.status} ${same.answer.body.slice(0, 200)}`);
        const shown = [...p.owner.ids].filter((id) => same.answer.body.includes(id));
        if (shown.length > 0) wrong.push(`${nameOf(r)} (${p.kind}): shows ${shown.join(', ')}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(tried).toBeGreaterThan(50);
  }, 120_000);

  it('gives nobody the reading another organization asked for with the same key', async () => {
    const { app, pairs } = made;
    const key = randomUUID();
    const jobs: string[] = [];
    for (const { stranger } of pairs.filter((p) => p.kind !== 'network')) {
      const form = new FormData();
      form.append('channel', 'web');
      form.append('file', new Blob([new Uint8Array(fileOf(key))]), 'prova.pdf');
      const request = new Request('http://a2.local', { method: 'POST', body: form });
      const sent = await app.inject({
        method: 'POST',
        url: '/v1/perception/jobs',
        headers: {
          ...stranger.headers,
          'content-type': request.headers.get('content-type') ?? '',
          'idempotency-key': key,
        },
        payload: Buffer.from(await request.arrayBuffer()),
      });
      // 200 would be the answer to a key already used.
      expect(sent.statusCode, sent.body).toBe(201);
      jobs.push(sent.json<{ data: { id: string } }>().data.id);
    }
    expect(new Set(jobs).size).toBe(2);
  });

  it('keeps what comes through an upload link in the organization of the link', async () => {
    const { app, prisma, pairs } = made;
    for (const { stranger, owner } of pairs) {
      const created = await app.inject({
        method: 'POST',
        url: '/upload-links',
        headers: stranger.headers,
        payload: {
          target: { kind: 'practice', practiceId: stranger.rows.get('practice')?.id },
          label: 'Prova',
        },
      });
      expect(created.statusCode).toBe(201);
      const { token } = created.json<{ data: { token: string } }>().data;
      const sent = await app.inject({
        method: 'POST',
        url: '/upload-links/upload',
        headers: { 'x-upload-token': token },
        payload: {
          fileName: 'prova.pdf',
          contentBase64: fileOf(owner.mark).toString('base64'),
        },
      });
      expect(sent.statusCode, sent.body).toBe(201);
      expect(sent.body).not.toMatch(new RegExp([...owner.ids].join('|')));
      const [last] = await prisma.companyDocument.findMany({
        where: { uploadLink: { orgId: stranger.orgId } },
        orderBy: { createdAt: 'desc' },
        take: 1,
      });
      expect(last?.orgId).toBe(stranger.orgId);
    }
  });

  it('leaves no trace of them in the data of who tried, and theirs as they were', async () => {
    const { prisma, pairs, tables, contents } = made;
    const traces: string[] = [];
    for (const [table, columns] of tables) {
      const owner = OWNER.find((n) => columns.some((c) => c.name === n));
      if (!owner) continue;
      for (const { owner: theirs, stranger } of pairs) {
        const found = await prisma.$queryRawUnsafe<Array<{ row: string }>>(
          `SELECT t::text AS row FROM "${table}" t WHERE t."${owner}" = $1::uuid AND t::text ~ $2`,
          stranger.orgId,
          [...theirs.ids].join('|'),
        );
        traces.push(...found.map((f) => `${table}: ${f.row.slice(0, 300)}`));
      }
    }
    expect(traces).toEqual([]);
    // And nothing of theirs changed, whatever was tried above.
    expect(await Promise.all(pairs.map((p) => contents(p.owner)))).toEqual(before);
  }, 120_000);
});
