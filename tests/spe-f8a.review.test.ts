/**
 * SPE F8a with PostgreSQL and the real server: a person reviews a draft (questions, corrections,
 * warnings, giving it up), the form of a module registers it once and closes it in the same
 * transaction, the files are deleted at their expiry, and an organization uses all this only once
 * the platform has turned it on. All the data are invented (dato di prova).
 */
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createCanvas } from '@napi-rs/canvas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextService } from '../src/ai/context/context.service.js';
import { DecisionEngine } from '../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../src/ai/execution/executor.service.js';
import { InterpreterService } from '../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../src/ai/normalization/normalizer.service.js';
import { Draft } from '../src/ai/perception/drafts/contracts.js';
import { PERCEPTION_JOB_QUEUED } from '../src/ai/perception/jobs/events.js';
import { processJob } from '../src/ai/perception/jobs/job-processor.js';
import { createJob, moveJob, type DraftView } from '../src/ai/perception/jobs/jobs.service.js';
import { deleteExpiredMedia } from '../src/ai/perception/jobs/retention.js';
import { MACHINE_PLATE_SCHEMA_ID } from '../src/ai/perception/schemas/index.js';
import { getSwitch, setSwitch } from '../src/ai/perception/settings.js';
import { loadConfig } from '../src/config/config.js';
import { SimulatedEmailSender } from '../src/core/email/email.sender.js';
import {
  PRODUCT_LABEL_SCHEMA_ID,
  registerFieldBookPerception,
} from '../src/core/field-book/perception/register.js';
import { LoginService } from '../src/core/identity/login.service.js';
import { PracticeApplicationService } from '../src/core/practice/practice.application.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import { LocalStorageService } from '../src/data/storage/storage.service.js';
import { buildServer } from '../src/interface/http/server.js';
import { createLogger } from '../src/shared/logger.js';

import { authHeaders, TEST_AUTH_ENV, TEST_AUTH_SECRET, testPrincipals } from './helpers/auth.js';
import { goodPhotos } from './helpers/photos.js';

import type { PerceptionChannel, PrismaClient } from '@prisma/client';

registerFieldBookPerception();
const DATABASE_URL = process.env.DATABASE_URL;

/** Different at every call by its shapes: a server without fonts draws every word the same. */
function image(): Buffer {
  const canvas = createCanvas(1280, 960);
  const g = canvas.getContext('2d');
  for (let i = 0; i < 48; i++) {
    g.fillStyle = `rgb(${randomInt(256)},${randomInt(256)},${randomInt(256)})`;
    g.fillRect((i % 8) * 160, Math.floor(i / 8) * 160, 160, 160);
  }
  return canvas.toBuffer('image/png');
}

type Who = 'admin' | 'member' | 'other' | 'stranger';
type View = DraftView & { data: Record<string, { value: string | null; source: string }> };

describe.runIf(Boolean(DATABASE_URL))('the review of a draft (SPE F8a)', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  let app: ReturnType<typeof buildServer>;
  let dir: string;
  let storage: LocalStorageService;
  const org = { a: '', b: '' };
  const people: Record<Who, string> = { admin: '', member: '', other: '', stranger: '' };
  const number = String(randomInt(900_000, 949_999));
  const second = String(Number(number) + 50_000);
  const NAME = `Rametto ${run}`;
  const products = { copper: '', other: '' };

  const orgOf = (who: Who) => (who === 'stranger' ? org.b : org.a);
  const roleOf = (who: Who) => (who === 'admin' || who === 'stranger' ? 'ADMIN' : 'MEMBER');
  const call = async (
    who: Who,
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    payload?: object,
  ): Promise<{ status: number; data: View; code: string; raw: Buffer; type: string }> => {
    const res = await app.inject({
      method,
      url,
      headers: authHeaders(orgOf(who), people[who], roleOf(who)),
      ...(payload ? { payload } : {}),
    });
    const type = String(res.headers['content-type']);
    const body = type.includes('json')
      ? res.json<{ data: View; error?: { code: string } }>()
      : undefined;
    return {
      status: res.statusCode,
      data: body?.data as View,
      code: body?.error?.code ?? '',
      raw: res.rawPayload,
      type,
    };
  };
  const at = (id: string, rest = '') => `/v1/perception/drafts/${id}${rest}`;

  /** Photos sent and read, with the text a reader would give for each. */
  const send = async (
    schemaId: string,
    texts: string[],
    more: { who?: Who; channel?: PerceptionChannel; processed?: boolean } = {},
  ) => {
    const who = more.who ?? 'member';
    const { job } = await createJob(
      prisma,
      {
        orgId: orgOf(who),
        userId: people[who],
        readAll: false,
        principal: {
          tenantId: orgOf(who),
          userId: people[who],
          role: roleOf(who),
          customPermissions: null,
        },
      },
      {
        channel: more.channel ?? 'WEB',
        schemaId,
        files: texts.map((_, i) => ({ fileName: `foto-${i}.png`, content: image() })),
      },
      { maxFiles: 5, maxPages: 5, maxFileBytes: 5_000_000 },
      { storage, countPdfPages: () => Promise.resolve(1), photos: goodPhotos, mode: 'LOCAL_ONLY' },
    );
    if (more.processed === false) return { job, id: '' };
    const message = await prisma.outboxMessage.findFirstOrThrow({
      where: { eventType: PERCEPTION_JOB_QUEUED, payload: { path: ['jobId'], equals: job.id } },
    });
    const left = [...texts];
    await processJob(
      prisma,
      { tenantId: orgOf(who), payload: message.payload, attempts: 1 },
      {
        storage,
        maxAttempts: 1,
        readers: {
          pdf: { extract: () => Promise.reject(new Error()), terminate: () => Promise.resolve() },
          mistral: null,
          tesseract: {
            extract: () =>
              Promise.resolve({ text: left.shift()!, source: 'ocr_image' as const, pages: 1 }),
          },
        },
      },
    );
    const draft = await prisma.perceptionDraft.findFirstOrThrow({ where: { jobId: job.id } });
    return { job, id: draft.id };
  };
  const label = (n = number, name = NAME) =>
    `${name}\nRegistrazione del Ministero della Salute n. ${n}\nLotto AB1234`;
  const treatment = (more: object = {}) => ({
    kind: 'treatment',
    data: {
      date: '2026-05-04',
      plot: 'Vigna di prova',
      crop: 'Vite',
      product: NAME,
      productId: products.copper,
      quantity: 2.5,
      unit: 'l_ha',
      ...more,
    },
  });
  const records = (channel = '') => `${channel}/sector/field_book/records`;
  const statusOf = async (id: string) =>
    (await prisma.perceptionDraft.findUniqueOrThrow({ where: { id } })).status;
  const filesOf = (orgId: string) => {
    const folder = path.join(dir, orgId);
    return existsSync(folder) ? readdirSync(folder).length : 0;
  };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    dir = mkdtempSync(path.join(tmpdir(), 'sinfonia-spe-f8a-'));
    storage = new LocalStorageService(dir);
    const tenants = new TenantRepository(prisma);
    const users = new UserRepository(prisma);
    for (const o of ['a', 'b'] as const) {
      org[o] = (await tenants.createTenant({ name: `Revisione ${o} ${run} (dato di prova)` })).id;
      await prisma.tenant.update({
        where: { id: org[o] },
        data: {
          module: 'agri',
          enabledFeatures: ['field_book'],
          miniAppFeatures: ['field_book'],
        },
      });
      await prisma.perceptionSettings.create({ data: { orgId: org[o], enabled: true } });
    }
    for (const who of Object.keys(people) as Who[]) {
      people[who] = (
        await users.createUser(orgOf(who), {
          email: `${who}-${run}@spe.local`,
          role: roleOf(who),
        })
      ).id;
    }
    const product = async (name: string, registrationNumber: string) =>
      (
        await prisma.plantProduct.create({
          data: {
            orgId: org.a,
            name,
            registrationNumber,
            holder: 'Titolare di prova',
            kind: 'FITOSANITARIO',
          },
        })
      ).id;
    products.copper = await product(NAME, number);
    products.other = await product(`Zolfino ${run}`, second);

    const cfg = loadConfig({
      NODE_ENV: 'test',
      PORT: '3048',
      DATABASE_URL: DATABASE_URL!,
      SERVICE_NAME: 'sinfonia-spe-f8a',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AI_PER_MINUTE: '100000',
      RATE_LIMIT_TENANT_PER_MINUTE: '100000',
      PERCEPTION_API: 'true',
      ...TEST_AUTH_ENV,
    });
    const service = new PracticeApplicationService(prisma);
    const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
    app = buildServer(cfg, createLogger(cfg), {
      principals: testPrincipals(prisma),
      prisma,
      practiceService: service,
      interpreterService: new InterpreterService(llm),
      executorService: new ExecutorService({ practiceService: service }),
      contextService: new ContextService(service),
      decisionEngine: new DecisionEngine(),
      normalizerService: new NormalizerService(),
      storage,
      login: new LoginService(prisma, new SimulatedEmailSender(), TEST_AUTH_SECRET, {
        webUrl: 'https://app.sinfonia.test/',
      }),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    const orgs = { in: [org.a, org.b] };
    await prisma?.outboxMessage.deleteMany({ where: { tenantId: orgs } });
    await prisma?.perceptionJob.deleteMany({ where: { orgId: orgs } });
    await prisma?.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers a question, records what was proposed, and is then ready', async () => {
    const { id } = await send(MACHINE_PLATE_SCHEMA_ID, ['PROVA GmbH\nMatricola AB0234\nAnno 2008']);
    const seen = await call('member', 'GET', at(id));
    expect(seen.status).toBe(200);
    expect(Draft.safeParse(seen.data).error).toBeUndefined();
    expect(seen.data).toMatchObject({
      status: 'needs_clarification',
      version: 0,
      target: null,
      photos: [{ available: true }],
    });

    const answer = { field: 'serialNumber', value: ' ABO234 ', version: 0 };
    const done = await call('member', 'POST', at(id, '/corrections'), answer);
    expect(done.status, done.code).toBe(200);
    expect(done.data).toMatchObject({
      status: 'ready_for_review',
      version: 1,
      data: { serialNumber: { value: 'ABO234', source: 'user' }, year: { value: '2008' } },
      clarifications: [{ field: 'serialNumber', answeredAt: expect.any(String) as string }],
    });
    const corrections = await prisma.perceptionCorrection.findMany({ where: { draftId: id } });
    expect(corrections).toMatchObject([
      { field: 'serialNumber', proposed: null, final: 'ABO234', authorId: people.member },
    ]);
    // The activity log has the field, not the value.
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: org.a, eventType: 'perception.draft.corrected' },
      orderBy: { createdAt: 'desc' },
    });
    expect(log.payload).toEqual({ draftId: id, fields: ['serialNumber'] });

    // Someone looking at the draft of before does not overwrite it.
    const late = await call('admin', 'POST', at(id, '/corrections'), {
      ...answer,
      value: 'AB0234',
    });
    expect([late.status, late.code]).toEqual([409, 'PERCEPTION_STATE_CHANGED']);
  });

  it('lets one of two people win when they answer together', async () => {
    const { id } = await send(MACHINE_PLATE_SCHEMA_ID, ['PROVA GmbH\nMatricola AB0234']);
    const both = await Promise.all(
      (['member', 'admin'] as const).map((who) =>
        call(who, 'POST', at(id, '/corrections'), {
          field: 'serialNumber',
          value: `DI-${who.toUpperCase()}`,
          version: 0,
        }),
      ),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.perceptionCorrection.count({ where: { draftId: id } })).toBe(1);
  });

  it('closes a question also when the person does not know, and says what is missing', async () => {
    const { id } = await send(MACHINE_PLATE_SCHEMA_ID, ['PROVA GmbH\nMatricola AB0234']);
    const done = await call('member', 'POST', at(id, '/corrections'), {
      field: 'serialNumber',
      value: null,
      version: 0,
    });
    expect(done.data.status).toBe('ready_for_review');
    expect(done.data.data.serialNumber.value).toBeNull();
    expect(done.data.checks).toContainEqual(
      expect.objectContaining({ code: 'FIELD_MISSING', ref: 'serialNumber' }),
    );
    const written = await call('member', 'POST', at(id, '/corrections'), {
      field: 'serialNumber',
      value: '77',
      version: 1,
    });
    expect(written.data.checks.map((c) => c.code)).not.toContain('FIELD_MISSING');
  });

  it('finds the product from the number chosen, and forgets it when another name is written', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label(), label(second)]);
    const seen = await call('member', 'GET', at(id));
    expect(seen.data.status).toBe('needs_clarification');
    const chosen = await call('member', 'POST', at(id, '/corrections'), {
      field: 'registrationNumber',
      value: number,
      version: 0,
    });
    expect(chosen.data).toMatchObject({
      status: 'ready_for_review',
      data: {
        product: { value: NAME, source: 'catalog', resolution: { ref: products.copper } },
        registrationNumber: { value: number },
        holder: { value: 'Titolare di prova', source: 'catalog' },
        lot: { value: 'AB1234' },
      },
    });
    const other = await call('member', 'POST', at(id, '/corrections'), {
      field: 'product',
      value: `Sconosciuto ${run}`,
      version: 1,
    });
    expect(other.data.data).toMatchObject({
      product: { value: `Sconosciuto ${run}`, source: 'user', resolution: { status: 'not_found' } },
      registrationNumber: { value: null },
      holder: { value: null },
    });
    expect(other.data.checks.map((c) => c.code)).toContain('PRODUCT_NOT_IN_CATALOG');
    // A row chosen in the list, which must be one the organization sees.
    const row = await call('member', 'POST', at(id, '/corrections'), {
      field: 'product',
      value: `Zolfino ${run}`,
      ref: products.other,
      version: 2,
    });
    expect(row.data.data).toMatchObject({ registrationNumber: { value: second } });
    expect(row.data.checks.map((c) => c.code)).not.toContain('PRODUCT_NOT_IN_CATALOG');
    const foreign = await prisma.plantProduct.create({
      data: { orgId: org.b, name: `Altrui ${run}`, kind: 'FITOSANITARIO' },
    });
    const stolen = await call('member', 'POST', at(id, '/corrections'), {
      field: 'product',
      value: `Altrui ${run}`,
      ref: foreign.id,
      version: 3,
    });
    expect(stolen.data.data.product).toMatchObject({ resolution: { status: 'not_found' } });
  });

  it('takes the option of a question as the product it names', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label(number, 'Etichetta rovinata')]);
    const seen = await call('member', 'GET', at(id));
    const [question] = seen.data.clarifications as Array<{ field: string; options: string[] }>;
    expect(question).toMatchObject({ field: 'product', options: [`${NAME} (reg. ${number})`] });
    const done = await call('member', 'POST', at(id, '/corrections'), {
      field: 'product',
      value: question.options[0],
      version: 0,
    });
    expect(done.data).toMatchObject({
      status: 'ready_for_review',
      data: {
        product: { value: NAME, resolution: { ref: products.copper } },
        registrationNumber: { value: number },
      },
    });
  });

  it('refuses a value of another kind, an unknown field and a check that cannot be accepted', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label()]);
    const correct = (field: string, value: string) =>
      call('member', 'POST', at(id, '/corrections'), { field, value, version: 0 });
    expect((await correct('expiresOn', '31/02/2027')).code).toBe('PERCEPTION_INVALID_VALUE');
    expect((await correct('product', 'x'.repeat(600))).code).toBe('PERCEPTION_INVALID_VALUE');
    expect((await correct('dose', '3')).code).toBe('PERCEPTION_UNKNOWN_FIELD');
    expect((await correct('expiresOn', '31/12/2027')).data.data.expiresOn.value).toBe('2027-12-31');

    const accept = (code: string, reason: string) =>
      call('member', 'POST', at(id, '/checks/accept'), { code, ref: 'product', reason });
    expect((await accept('READ_BY_OCR', ' ')).code).toBe('PERCEPTION_REASON_REQUIRED');
    expect((await accept('FIELD_MISSING', 'non serve')).code).toBe(
      'PERCEPTION_CHECK_NOT_ACCEPTABLE',
    );
    const ok = await accept('READ_BY_OCR', 'Controllata con la confezione');
    expect(ok.data.checks).toContainEqual(
      expect.objectContaining({
        code: 'READ_BY_OCR',
        accepted: { reason: 'Controllata con la confezione' },
      }),
    );
  });

  it('gives the photo, and everything else, only to whom may see the draft', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label()]);
    const { data } = await call('member', 'GET', at(id));
    const photo = at(id, `/photos/${data.photos[0].id}`);
    const mine = await call('member', 'GET', photo);
    expect([mine.status, mine.type]).toEqual([200, 'image/png']);
    expect(mine.raw.subarray(1, 4).toString()).toBe('PNG');
    expect((await call('admin', 'GET', photo)).status).toBe(200);
    // The photo of another draft is not reached through this one.
    const elsewhere = await send(PRODUCT_LABEL_SCHEMA_ID, [label()], { who: 'other' });
    expect((await call('member', 'GET', at(elsewhere.id, photo.slice(at(id).length)))).status).toBe(
      404,
    );
    const before = await prisma.perceptionDraft.findUniqueOrThrow({ where: { id } });
    for (const who of ['other', 'stranger'] as const) {
      const attempts = [
        await call(who, 'GET', at(id)),
        await call(who, 'GET', photo),
        await call(who, 'POST', at(id, '/corrections'), { field: 'lot', value: 'X1', version: 0 }),
        await call(who, 'POST', at(id, '/checks/accept'), {
          code: 'READ_BY_OCR',
          ref: 'product',
          reason: 'provo',
        }),
        await call(who, 'POST', at(id, '/reject'), { reason: 'provo' }),
        await call(who, 'POST', records(), { ...treatment(), perceptionDraftId: id }),
      ];
      // The save of another organization stops earlier: the product is not one of its own.
      const save = who === 'other' ? 404 : 400;
      expect(attempts.map((r) => r.status)).toEqual([404, 404, 404, 404, 404, save]);
    }
    expect(await prisma.perceptionDraft.findUniqueOrThrow({ where: { id } })).toEqual(before);
  });

  it('gives a draft up with a reason, and then takes nothing more', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label()]);
    expect((await call('member', 'POST', at(id, '/reject'), { reason: '' })).code).toBe(
      'PERCEPTION_REASON_REQUIRED',
    );
    const done = await call('member', 'POST', at(id, '/reject'), { reason: 'Foto sbagliata' });
    expect(done.data.status).toBe('rejected');
    const late = await call('member', 'POST', at(id, '/corrections'), {
      field: 'lot',
      value: 'X1',
      version: 0,
    });
    expect([late.status, late.code]).toEqual([409, 'PERCEPTION_DRAFT_CLOSED']);
    const save = await call('member', 'POST', records(), { ...treatment(), perceptionDraftId: id });
    expect(save.code).toBe('PERCEPTION_DRAFT_CLOSED');
  });

  it('is registered once by the form of the treatment, with its photo and what was changed', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label()]);
    const body = {
      ...treatment({ product: `Zolfino ${run}`, productId: products.other }),
      perceptionDraftId: id,
    };
    const [one, two] = await Promise.all([
      call('member', 'POST', records(), body),
      call('member', 'POST', records(), body),
    ]);
    expect([one.status, two.status].sort()).toEqual([201, 409]);
    const saved = (one.status === 201 ? one : two).data as unknown as {
      id: string;
      attachments: unknown[];
    };
    expect(saved.attachments).toHaveLength(1);
    const draft = await prisma.perceptionDraft.findUniqueOrThrow({
      where: { id },
      include: { corrections: { orderBy: { field: 'asc' } } },
    });
    expect(draft).toMatchObject({
      status: 'COMPLETED',
      targetType: 'sector_record',
      targetId: saved.id,
      closedBy: people.member,
    });
    expect(draft.corrections.map((c) => [c.field, c.proposed, c.final])).toEqual([
      ['product', NAME, `Zolfino ${run}`],
      ['registrationNumber', number, second],
    ]);
    // Neither entry nor file is left of the save that lost.
    const entries = await prisma.sectorRecord.findMany({
      where: { orgId: org.a, createdBy: people.member },
    });
    expect(entries.map((e) => e.id)).toEqual([saved.id]);
    const known =
      (await prisma.perceptionMedia.count({ where: { orgId: org.a } })) +
      (await prisma.sectorRecordAttachment.count({ where: { orgId: org.a } }));
    expect(filesOf(org.a)).toBe(known);
    const again = await call('member', 'POST', records(), body);
    expect(again.code).toBe('PERCEPTION_DRAFT_REGISTERED');
  });

  it('records also what the person took away in the form', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label()]);
    // The name written by hand, without the row of the catalog: the entry has no number.
    const saved = await call('member', 'POST', records(), {
      ...treatment({ productId: null }),
      perceptionDraftId: id,
    });
    expect(saved.status, saved.code).toBe(201);
    const corrections = await prisma.perceptionCorrection.findMany({ where: { draftId: id } });
    expect(corrections).toMatchObject([
      { field: 'registrationNumber', proposed: number, final: null },
    ]);
  });

  it('leaves the draft as it was when the form is refused, or a question is open', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label()]);
    const files = filesOf(org.a);
    const refused = await call('member', 'POST', records(), {
      ...treatment({ date: '2099-01-01' }),
      perceptionDraftId: id,
    });
    expect(refused.status).toBe(400);
    expect(await statusOf(id)).toBe('READY_FOR_REVIEW');
    expect(filesOf(org.a)).toBe(files);

    const doubt = await send(PRODUCT_LABEL_SCHEMA_ID, [label(), label(second)]);
    const entries = await prisma.sectorRecord.count({ where: { orgId: org.a } });
    const open = await call('member', 'POST', records(), {
      ...treatment(),
      perceptionDraftId: doubt.id,
    });
    expect([open.status, open.code]).toEqual([409, 'PERCEPTION_QUESTIONS_OPEN']);
    // The plate of a machine is not a treatment, and a harvest does not come from a label.
    const plate = await send(MACHINE_PLATE_SCHEMA_ID, ['PROVA GmbH\nMatricola 223344']);
    const wrong = await call('member', 'POST', records(), {
      ...treatment(),
      perceptionDraftId: plate.id,
    });
    expect(wrong.code).toBe('PERCEPTION_WRONG_SCHEMA');
    expect(await prisma.sectorRecord.count({ where: { orgId: org.a } })).toBe(entries);
  });

  it('is registered by the forms of the equipment and of the products', async () => {
    const plate = await send(MACHINE_PLATE_SCHEMA_ID, ['PROVA GmbH\nMatricola 223344']);
    const equipment = {
      name: 'Prova GmbH',
      kind: 'IRRORATRICE',
      identifier: '223845',
      perceptionDraftId: plate.id,
    };
    // Adding equipment is for who manages the whole field book.
    expect((await call('member', 'POST', '/equipment', equipment)).status).toBe(403);
    const made = await call('admin', 'POST', '/equipment', equipment);
    expect(made.status, made.code).toBe(201);
    expect(await call('member', 'GET', at(plate.id))).toMatchObject({
      data: {
        status: 'completed',
        target: { type: 'field_equipment', id: made.data.id },
        data: { serialNumber: { value: '223845', source: 'user' } },
      },
    });
    expect((await call('admin', 'POST', '/equipment', equipment)).code).toBe(
      'PERCEPTION_DRAFT_REGISTERED',
    );
    expect(await prisma.fieldEquipment.count({ where: { orgId: org.a } })).toBe(1);

    const text = label(String(Number(number) - 1), `Nuovo ${run}`);
    const unknown = await send(PRODUCT_LABEL_SCHEMA_ID, [text]);
    const product = await call('admin', 'POST', '/products', {
      name: `Nuovo ${run}`,
      registrationNumber: String(Number(number) - 1),
      kind: 'FITOSANITARIO',
      perceptionDraftId: unknown.id,
    });
    expect(product.status, product.code).toBe(201);
    expect(await statusOf(unknown.id)).toBe('COMPLETED');
  });

  it('follows the switch of the channel the photo came from', async () => {
    await prisma.tenant.update({ where: { id: org.a }, data: { miniAppFeatures: [] } });
    const sent = send(PRODUCT_LABEL_SCHEMA_ID, [label()], { channel: 'TMA' });
    await expect(sent).rejects.toMatchObject({ code: 'SECTOR_FEATURE_OFF' });
    await send(PRODUCT_LABEL_SCHEMA_ID, [label()]);
    await prisma.tenant.update({
      where: { id: org.a },
      data: { miniAppFeatures: ['field_book'], enabledFeatures: [] },
    });
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label()], { channel: 'TMA' });
    expect((await call('member', 'GET', at(id))).status).toBe(200);
    const saved = await call('member', 'POST', records('/miniapp'), {
      ...treatment(),
      perceptionDraftId: id,
    });
    expect(saved.status, saved.code).toBe(201);
    await prisma.tenant.update({ where: { id: org.a }, data: { enabledFeatures: ['field_book'] } });
  });

  it('is off for an organization until the platform turns it on', async () => {
    const { id } = await send(PRODUCT_LABEL_SCHEMA_ID, [label()], { who: 'stranger' });
    const actor = { userId: people.admin };
    expect(await setSwitch(prisma, actor, org.b, false)).toEqual({ orgId: org.b, enabled: false });
    for (const [method, url] of [
      ['GET', at(id)],
      ['GET', at(id, `/photos/${randomUUID()}`)],
      ['POST', at(id, '/corrections')],
      ['POST', at(id, '/checks/accept')],
      ['POST', at(id, '/reject')],
      ['POST', '/v1/perception/jobs'],
      ['POST', '/v1/perception/media/quality-check'],
    ] as const) {
      const res = await call('stranger', method, url, method === 'POST' ? {} : undefined);
      expect([url, res.status, res.code]).toEqual([url, 403, 'PERCEPTION_OFF']);
    }
    await setSwitch(prisma, actor, org.b, true);
    expect(await getSwitch(prisma, org.b)).toEqual({ orgId: org.b, enabled: true });
    expect((await call('stranger', 'GET', at(id))).status).toBe(200);
    const log = await prisma.platformAuditLog.findMany({
      where: { orgId: org.b, action: 'PERCEPTION_SWITCH_CHANGED' },
      orderBy: { createdAt: 'asc' },
    });
    expect(log.map((l) => l.payload)).toEqual([
      { enabled: false, before: true },
      { enabled: true, before: false },
    ]);
    // An administrator of an organization is not one of the platform.
    const url = `/platform/perception/organizations/${org.b}`;
    expect((await call('stranger', 'PUT', url, { enabled: true })).status).toBeGreaterThan(400);
    expect((await call('stranger', 'GET', url)).status).toBeGreaterThan(400);
  });

  // F8b: the screens offer the photo only where it is read.
  it('tells the dashboard and the Mini App whether photos are read', async () => {
    const shown = async () => {
      const me = await call('stranger', 'GET', '/auth/me');
      return (me.data as unknown as { current: { perception: boolean } }).current.perception;
    };
    const actor = { userId: people.admin };
    expect(await shown()).toBe(true);
    await setSwitch(prisma, actor, org.b, false);
    expect(await shown()).toBe(false);
    await setSwitch(prisma, actor, org.b, true);
  });

  it('deletes the files at their expiry, whatever became of the job', async () => {
    const make = (processed = true) =>
      send(PRODUCT_LABEL_SCHEMA_ID, [label()], { who: 'stranger', processed });
    const [open, given, failed, queued, stuck, fresh] = [
      await make(),
      await make(),
      await make(false),
      await make(false),
      await make(false),
      await make(),
    ];
    await call('stranger', 'POST', at(given.id, '/reject'), { reason: 'Foto sbagliata' });
    const step = (id: string, to: 'PROCESSING' | 'FAILED') =>
      moveJob(prisma, { orgId: org.b, id, to, userId: null });
    await step(failed.job.id, 'PROCESSING');
    await step(failed.job.id, 'FAILED');
    await step(stuck.job.id, 'PROCESSING');
    const old = [open, given, failed, queued, stuck].map((x) => x.job.id);
    await prisma.perceptionMedia.updateMany({
      where: { jobId: { in: old } },
      data: { expiresAt: new Date('2026-01-01T00:00:00Z') },
    });
    const media = (jobId: string) => prisma.perceptionMedia.findFirstOrThrow({ where: { jobId } });
    // One is gone already, and one cannot be deleted today.
    await storage.delete(org.b, (await media(given.job.id)).storageKey!);
    const blocked = (await media(open.job.id)).storageKey!;
    // The suspended organizations too.
    await prisma.tenant.update({ where: { id: org.b }, data: { status: 'SUSPENDED' } });

    const now = new Date('2026-01-02T00:00:00Z');
    const first = await deleteExpiredMedia(
      prisma,
      {
        delete: (orgId, key) =>
          key === blocked
            ? Promise.reject(new Error('storage non raggiungibile'))
            : storage.delete(orgId, key),
      },
      now,
    );
    expect(first.failed).toBeGreaterThanOrEqual(1);
    const jobStatus = async (id: string) =>
      (await prisma.perceptionJob.findUniqueOrThrow({ where: { id } })).status;
    expect(await jobStatus(open.job.id)).toBe('READ');
    expect((await media(open.job.id)).deletedAt).toBeNull();
    for (const x of [given, failed, queued, stuck]) {
      expect(await jobStatus(x.job.id)).toBe('EXPIRED');
      const m = await media(x.job.id);
      expect(m.deletedAt).toEqual(now);
      expect(existsSync(path.join(dir, m.storageKey!))).toBe(false);
    }
    // What a person closed stays as they closed it.
    expect(await statusOf(given.id)).toBe('REJECTED');

    await deleteExpiredMedia(prisma, storage, now);
    expect(existsSync(path.join(dir, blocked))).toBe(false);
    expect(await statusOf(open.id)).toBe('EXPIRED');
    expect(existsSync(path.join(dir, (await media(fresh.job.id)).storageKey!))).toBe(true);
    expect(await statusOf(fresh.id)).toBe('READY_FOR_REVIEW');

    await prisma.tenant.update({ where: { id: org.b }, data: { status: 'ACTIVE' } });
    const seen = await call('stranger', 'GET', at(open.id));
    expect(seen.data).toMatchObject({ status: 'expired', photos: [{ available: false }] });
    const photo = await call('stranger', 'GET', at(open.id, `/photos/${seen.data.photos[0].id}`));
    expect([photo.status, photo.code]).toEqual([410, 'PERCEPTION_FILE_GONE']);
    // The database refuses to bring one back.
    await expect(
      prisma.perceptionMedia.updateMany({
        where: { jobId: open.job.id },
        data: { deletedAt: null },
      }),
    ).rejects.toThrow(/never comes back/);
  });
});
