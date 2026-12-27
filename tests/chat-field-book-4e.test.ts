/**
 * Fase 4E-1 (QD-10, WF-B): an entry of the field book written step by step in chat. The plot, the
 * crop of the plan, the day, the product of the catalog, the quantity with its unit (asked when it
 * is missing), the operator; a summary, then saved in review by the same service as the dashboard.
 * Nothing is guessed; a confirmation sent twice saves once; an entry expires after 30 minutes.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi, type Mock } from 'vitest';

import { todayInRome } from '../src/core/compliance/compliance.dates.js';
import { SectorRecordService } from '../src/core/sector/sector-records.service.js';
import { createPrismaClient } from '../src/data/db/prisma.js';
import { TenantRepository } from '../src/data/repositories/tenant.repository.js';
import { UserRepository } from '../src/data/repositories/user.repository.js';
import {
  InMemoryConversationMemory,
  PrismaConversationMemory,
} from '../src/interface/conversation/conversation.memory.js';
import {
  ConversationService,
  type ReplyOptions,
} from '../src/interface/conversation/conversation.service.js';
import {
  ENTRY_TTL_MS,
  FieldBookFlow,
  fieldBookStart,
  parseAmount,
  parseDay,
  parseNumber,
  type FieldBookPort,
} from '../src/interface/conversation/field-book.flow.js';
import { createFieldBookPort } from '../src/interface/conversation/field-book.port.js';
import { FIELD_BOOK_RECORDS } from '../src/modules/sector-records.js';

import type { Tenant } from '../src/core/tenant/tenant.store.js';
import type { PrismaClient } from '@prisma/client';

const DATABASE_URL = process.env.DATABASE_URL;

describe('reading what is written in chat (Fase 4E-1)', () => {
  it('starts an entry from the menu or from its kind', () => {
    expect(fieldBookStart('🌾 Quaderno')).toEqual({ kind: null });
    expect(fieldBookStart('quaderno')).toEqual({ kind: null });
    expect(fieldBookStart('Nuovo trattamento')).toEqual({ kind: 'treatment' });
    expect(fieldBookStart('irrigazione')).toEqual({ kind: 'irrigation' });
    expect(fieldBookStart('nuova semina')).toEqual({ kind: 'sowing' });
    expect(fieldBookStart('trattamento del 3 marzo con rame')).toBeNull();
  });

  it('reads Italian numbers, amounts with their unit and days', () => {
    expect(parseNumber('2,5')).toBe(2.5);
    expect(parseNumber('1.234,5')).toBe(1234.5);
    expect(parseNumber('due')).toBeNull();
    const units = ['kg_ha', 'l_ha', 'kg', 'l', 'q', 't'];
    expect(parseAmount('2,5 l/ha', units)).toEqual({ value: 2.5, unit: 'l_ha' });
    expect(parseAmount('20 litri', units)).toEqual({ value: 20, unit: 'l' });
    expect(parseAmount('3 kg per ettaro', units)).toEqual({ value: 3, unit: 'kg_ha' });
    // No unit, or one the kind does not have: never guessed.
    expect(parseAmount('2,5', units)).toEqual({ value: 2.5, unit: null });
    expect(parseAmount('10 piantine', units)).toEqual({ value: 10, unit: null });
    expect(parseDay('oggi', '2026-03-10')).toBe('2026-03-10');
    expect(parseDay('ieri', '2026-03-01')).toBe('2026-02-28');
    expect(parseDay('5/3', '2026-03-10')).toBe('2026-03-05');
    expect(parseDay('31/02/2026', '2026-03-10')).toBeNull();
  });
});

const PLOT = { id: 'p-1', name: 'Vigna alta', area: 20_000, crops: {} as Record<string, string[]> };

function port(): Omit<FieldBookPort, 'save'> & { save: Mock<FieldBookPort['save']> } {
  PLOT.crops[todayInRome().slice(0, 4)] = ['Vite'];
  return {
    options: () =>
      Promise.resolve({
        kinds: FIELD_BOOK_RECORDS,
        plots: [PLOT],
        operators: [{ id: 'o-1', name: 'Anna' }],
        equipment: [],
      }),
    products: (_actor, _kind, q) =>
      Promise.resolve(
        /rame/i.test(q) ? [{ id: 'pr-1', name: 'Rame 20', registrationNumber: '12345' }] : [],
      ),
    save: vi
      .fn<FieldBookPort['save']>()
      .mockResolvedValue({ id: 'r-1', title: 'Rame 20 · Vite', state: 'IN_REVIEW', reasons: [] }),
  };
}

function conversation(fieldBook: FieldBookPort) {
  const tenant = { id: 't-1', name: 'Azienda Prova', disabledFeatures: [] } as unknown as Tenant;
  const memory = new InMemoryConversationMemory();
  const service = new ConversationService(
    {
      practiceService: { executeCommand: vi.fn() },
      complianceService: {
        listDeadlines: vi.fn().mockResolvedValue([]),
        createDeadline: vi.fn(),
        closeDeadline: vi.fn(),
      },
      handleMessage: vi.fn().mockResolvedValue('risposta AI'),
      fieldBook,
      memory,
    },
    {
      name: 'telegram',
      identity: {
        resolve: () =>
          Promise.resolve({
            tenant,
            userId: 'u-1',
            role: 'MEMBER' as const,
            customPermissions: null,
          }),
      },
      miniAppUrl: 'https://esempio.test/app/tg',
    },
  );
  const sent: Array<{ text: string; options?: ReplyOptions }> = [];
  const say = (text: string) =>
    service.handle({ senderId: '1', text }, (t, o) => {
      sent.push({ text: t, options: o });
      return Promise.resolve();
    });
  const buttons = () => (sent.at(-1)?.options?.buttons ?? []).map((b) => b.label);
  return { say, sent, buttons, memory };
}

describe('the field book step by step in chat (Fase 4E-1)', () => {
  it('offers «🌾 Quaderno» in the menu and in the help', async () => {
    const c = conversation(port());
    await c.say('/start');
    // The greeting has the menu; the Mini App button follows it.
    const menu = c.sent.find((m) => m.options?.menu)?.options?.menu;
    expect(Array.isArray(menu) ? menu.map((b) => b.label) : []).toContain('🌾 Quaderno');
    await c.say('aiuto');
    expect(c.sent.at(-1)?.text).toContain('scrivi "quaderno"');
  });

  it('writes a treatment, asking the unit, and saves it once in review', async () => {
    const book = port();
    const c = conversation(book);
    await c.say('🌾 Quaderno');
    expect(c.sent[0]?.text).toContain('Azienda Prova');
    expect(c.buttons()).toContain('Trattamento fitosanitario');
    await c.say('Trattamento fitosanitario');
    expect(c.buttons()).toEqual(['Vigna alta', '✍️ Altro (scrivilo)', '❌ Annulla']);
    await c.say('Vigna alta');
    expect(c.buttons()).toEqual(['Vite', '❌ Annulla']);
    await c.say('Vite');
    expect(c.buttons()).toContain('Ieri');
    await c.say('ieri');
    await c.say('rame');
    expect(c.buttons()).toContain('Rame 20 (reg. 12345)');
    await c.say('Rame 20 (reg. 12345)');
    await c.say('2,5');
    expect(c.sent.at(-1)?.text).toContain('In che unità?');
    await c.say('l/ha');
    expect(c.buttons()).toContain("Tutto l'appezzamento (2,0000 ha)");
    await c.say('tutto');
    await c.say('salta'); // Avversità
    expect(c.buttons()).toEqual(['Anna', '✍️ Altro (scrivilo)', '⏭️ Salta', '❌ Annulla']);
    await c.say('Anna');
    await c.say('salta'); // Attrezzatura
    const summary = c.sent.at(-1)?.text ?? '';
    expect(summary).toContain('Riepilogo — Trattamento fitosanitario per Azienda Prova');
    expect(summary).toContain('• Quantità: 2,5 l/ha');
    expect(summary).toContain('• Prodotto commerciale: Rame 20 (reg. 12345) (dal catalogo)');
    await c.say('conferma');

    const yesterday = parseDay('ieri', todayInRome());
    expect(book.save).toHaveBeenCalledTimes(1);
    expect(book.save).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 't-1' }), {
      kind: 'treatment',
      draft: false,
      via: 'telegram',
      data: {
        plotId: 'p-1',
        plot: 'Vigna alta',
        crop: 'Vite',
        date: yesterday,
        product: 'Rame 20',
        productId: 'pr-1',
        quantity: 2.5,
        unit: 'l_ha',
        area: 2,
        operatorId: 'o-1',
        operator: 'Anna',
      },
    });
    expect(c.sent.at(-1)?.text).toContain('✅ Registrata nel quaderno: «Rame 20 · Vite»');
    expect(c.sent.at(-1)?.options?.webApp?.url).toBe('https://esempio.test/app/tg');
    // A second «conferma» finds nothing to save.
    await c.say('conferma');
    expect(book.save).toHaveBeenCalledTimes(1);
  });

  it('refuses a day after today and a product written by hand stays so', async () => {
    const book = port();
    const c = conversation(book);
    await c.say('nuova concimazione');
    await c.say('Altro');
    await c.say('Campo dietro casa');
    await c.say('Mais');
    await c.say('01/01/2999');
    expect(c.sent.at(-1)?.text).toContain('La data non può essere dopo oggi');
    await c.say('oggi');
    await c.say('Letame del vicino');
    expect(c.sent.some((m) => m.text.includes('non è nel catalogo'))).toBe(true);
    for (let i = 0; i < 6; i++) await c.say('salta');
    await c.say('salva come bozza');
    expect(book.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'fertilization',
        draft: true,
      }),
    );
    const saved = book.save.mock.calls[0][1] as { data: Record<string, unknown> };
    expect(saved.data).toMatchObject({ plot: 'Campo dietro casa', product: 'Letame del vicino' });
    expect(saved.data.plotId).toBeUndefined();
    expect(saved.data.productId).toBeUndefined();
  });

  it('closes an entry when another command comes, and on «annulla»', async () => {
    const book = port();
    const c = conversation(book);
    await c.say('irrigazione');
    await c.say('scadenze');
    expect(c.sent.some((m) => m.text.includes('Ho chiuso la voce del quaderno'))).toBe(true);
    await c.say('lavorazione');
    await c.say('annulla');
    expect(c.sent.at(-1)?.text).toContain('Voce annullata');
    expect(await c.memory.getPendingEntry('u-1')).toBeNull();
    expect(book.save).not.toHaveBeenCalled();
  });
});

describe('an entry in progress (Fase 4E-1)', () => {
  const actor = { tenantId: 't-1', userId: 'u-1', role: 'ADMIN' as const, customPermissions: null };
  const ctx = { actor, tenantName: 'Azienda', via: 'telegram' as const };
  const quiet = () => Promise.resolve();

  async function atSummary(now: () => Date) {
    const memory = new InMemoryConversationMemory();
    const book = port();
    const flow = new FieldBookFlow(memory, book, now);
    await flow.start(ctx, 'tillage', quiet);
    for (const answer of ['Vigna alta', 'salta', 'oggi', 'Aratura']) {
      await flow.answer(ctx, answer, quiet);
    }
    for (let i = 0; i < 4; i++) await flow.answer(ctx, 'salta', quiet);
    return { flow, book, memory };
  }

  it('saves once when the confirmation arrives twice at the same time', async () => {
    const { flow, book } = await atSummary(() => new Date());
    await Promise.all([flow.answer(ctx, 'conferma', quiet), flow.answer(ctx, 'conferma', quiet)]);
    expect(book.save).toHaveBeenCalledTimes(1);
    expect(book.save.mock.calls[0][1]).toMatchObject({
      kind: 'tillage',
      data: { plot: 'Vigna alta', operation: 'ploughing' },
    });
  });

  it('expires after 30 minutes without answers', async () => {
    let now = Date.now();
    const { flow, book } = await atSummary(() => new Date(now));
    now += ENTRY_TTL_MS + 1;
    const replies: string[] = [];
    expect(
      await flow.answer(ctx, 'conferma', (t) => {
        replies.push(t);
        return Promise.resolve();
      }),
    ).toBe(true);
    expect(replies[0]).toContain('è scaduta');
    expect(book.save).not.toHaveBeenCalled();
  });
});

describe.runIf(Boolean(DATABASE_URL))('the field book in chat (Fase 4E-1) with PostgreSQL', () => {
  const run = randomUUID().slice(0, 8);
  let prisma: PrismaClient;
  const actor = { tenantId: '', userId: '', role: 'ADMIN' as const, customPermissions: null };

  beforeAll(async () => {
    prisma = createPrismaClient(DATABASE_URL!);
    await prisma.$connect();
    actor.tenantId = (
      await new TenantRepository(prisma).createTenant({ name: `Azienda 4E ${run}`, module: 'agri' })
    ).id;
    actor.userId = (
      await new UserRepository(prisma).createUser(actor.tenantId, {
        email: `admin-${run}@pr4e.local`,
        role: 'ADMIN',
      })
    ).id;
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('follows the Mini App switch and records the chat in the history', async () => {
    const book = createFieldBookPort(prisma, new SectorRecordService(prisma));
    await prisma.tenant.update({
      where: { id: actor.tenantId },
      data: { enabledFeatures: ['field_book'], miniAppFeatures: [] },
    });
    expect(await book.options(actor, 'telegram')).toBeNull();
    // SinfonIA Mobile has no switch of its own (M10d): on in the dashboard, it is on there too.
    expect(await book.options(actor, 'mobile')).not.toBeNull();
    await prisma.tenant.update({
      where: { id: actor.tenantId },
      data: { miniAppFeatures: ['field_book'] },
    });
    expect((await book.options(actor, 'telegram'))?.kinds.map((k) => k.kind)).toContain('tillage');

    const saved = await book.save(actor, {
      kind: 'tillage',
      data: { date: todayInRome(), plot: `Campo ${run}`, operation: 'ploughing' },
      draft: false,
      via: 'telegram',
    });
    expect(saved).toEqual({
      id: expect.any(String) as string,
      title: `Aratura · Campo ${run}`,
      state: 'IN_REVIEW',
      reasons: [],
    });
    const version = await prisma.sectorRecordVersion.findFirst({
      where: { orgId: actor.tenantId },
      select: { channel: true },
    });
    expect(version?.channel).toBe('telegram');

    const phone = await book.save(actor, {
      kind: 'tillage',
      data: { date: todayInRome(), plot: `Orto ${run}`, operation: 'ploughing' },
      draft: true,
      via: 'mobile',
    });
    const written = await prisma.sectorRecordVersion.findFirst({
      where: { recordId: phone.id },
      select: { channel: true },
    });
    expect(written?.channel).toBe('mobile');
  });

  it('keeps the entry in progress across restarts and lets one confirmation take it', async () => {
    const memory = new PrismaConversationMemory(prisma);
    await memory.setPendingEntry(actor.tenantId, actor.userId, { v: 1, id: 'e-1' });
    expect(await new PrismaConversationMemory(prisma).getPendingEntry(actor.userId)).toEqual({
      v: 1,
      id: 'e-1',
    });
    const taken = await Promise.all([
      memory.claimPendingEntry(actor.userId, 'e-1'),
      memory.claimPendingEntry(actor.userId, 'e-1'),
    ]);
    expect(taken.filter(Boolean)).toHaveLength(1);
    expect(await memory.getPendingEntry(actor.userId)).toBeNull();
  });
});
