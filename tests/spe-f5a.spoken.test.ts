/**
 * SPE F5a: Italian as people say it, turned into numbers, quantities, areas and days by fixed
 * rules, and the chat of the field book that uses them. All sentences are invented.
 */
import { describe, expect, it, vi, type Mock } from 'vitest';

import {
  spokenDay,
  spokenHectares,
  spokenNumber,
  spokenQuantity,
} from '../src/ai/perception/shared/normalize/index.js';
import { InMemoryConversationMemory } from '../src/interface/conversation/conversation.memory.js';
import {
  FieldBookFlow,
  type FieldBookPort,
} from '../src/interface/conversation/field-book.flow.js';
import {
  named,
  parseAmount,
  parseDay,
  parseUnit,
  similarNames,
} from '../src/interface/conversation/field-book.parse.js';
import { parseWebhookPayload } from '../src/interface/whatsapp/whatsapp.channel.js';
import { FIELD_BOOK_RECORDS } from '../src/modules/sector-records.js';

import type { Proposal } from '../src/ai/field-book/field-book-extractor.js';

const UNITS = ['kg_ha', 'l_ha', 'kg', 'l', 'q', 't'];

describe('spoken numbers', () => {
  it.each([
    ['due', 2],
    ['due e mezzo', 2.5],
    ['2 e mezzo', 2.5],
    ['mezzo', 0.5],
    ['tre quarti', 0.75],
    ['due virgola cinque', 2.5],
    ['due virgola zero cinque', 2.05],
    ['ventitré', 23],
    ['centottanta', 180],
    ['cento venti', 120],
    ['milleduecento', 1200],
    ['duemila cinquecento', 2500],
    ['2,5.', 2.5],
    ['1.234,5', 1234.5],
  ])('reads «%s»', (text, value) => {
    expect(spokenNumber(text)).toBe(value);
  });

  it.each([
    'circa due',
    'un paio',
    'venti due',
    '-2',
    'due o tre',
    'due virgola cinque e mezzo',
    '',
  ])('does not guess «%s»', (text) => {
    expect(spokenNumber(text)).toBeNull();
  });
});

describe('spoken quantities and areas', () => {
  it.each([
    ["due litri e mezzo all'ettaro", 2.5, 'l_ha'],
    ['Due litri e mezzo all’ettaro.', 2.5, 'l_ha'],
    ['mezzo litro per ettaro', 0.5, 'l_ha'],
    ['2,5l/ha', 2.5, 'l_ha'],
    ['250 grammi per ettaro', 0.25, 'kg_ha'],
    ['trecento ml', 0.3, 'l'],
    ['un quintale e mezzo', 1.5, 'q'],
    ["tre quintali all'ettaro", 300, 'kg_ha'],
    ['due e mezzo', 2.5, null],
    ['20 piantine', 20, null],
    // Two numbers, or the dose for the water: never the first number alone.
    ['2 chili e 200 grammi', null, null],
    ['due chili e duecento', null, null],
    ['200 g/hl', null, null],
    ["due litri all'ettolitro", null, null],
  ])('reads «%s»', (text, value, unit) => {
    expect(parseAmount(text, UNITS)).toEqual({ value, unit });
  });

  it('keeps the unit said, and answers the question of the unit', () => {
    expect(spokenQuantity('250 grammi')).toEqual({
      unit: 'kg',
      factor: 0.001,
      perHectare: false,
      value: 250,
    });
    expect(parseUnit("litri all'ettaro", UNITS)).toBe('l_ha');
    // The number was already written: grams would change it.
    expect(parseUnit('grammi', UNITS)).toBeNull();
  });

  it('reads areas, and asks when «metri» is not clear', () => {
    expect(spokenHectares('un ettaro e mezzo')).toBe(1.5);
    expect(spokenHectares('5.000 metri quadri')).toBe(0.5);
    expect(spokenHectares('1,5 ha')).toBe(1.5);
    expect(spokenHectares('5000 metri')).toBeNull();
  });
});

describe('spoken days', () => {
  it.each([
    ['Stamattina.', '2026-03-01'],
    ['ieri sera', '2026-02-28'],
    ['l’altro ieri', '2026-02-27'],
    ['tre giorni fa', '2026-02-26'],
    ['12 febbraio', '2026-02-12'],
    ['il primo marzo', '2026-03-01'],
    ['sabato 28 febbraio', '2026-02-28'],
    ['31 dicembre 2025', '2025-12-31'],
    // One day of the week alone, or a common way to say weeks: which day?
    ['lunedì', null],
    ['lunedì 28 febbraio', null],
    ['otto giorni fa', null],
    ['quindici giorni fa', null],
    ['31 febbraio', null],
    ['stanotte', null],
  ])('reads «%s»', (text, day) => {
    expect(spokenDay(text, '2026-03-01')).toBe(day);
    expect(parseDay(text, '2026-03-01')).toBe(day);
  });

  it('goes back over the year', () => {
    expect(spokenDay("l'altro ieri", '2026-01-01')).toBe('2025-12-30');
  });
});

describe('names said in a sentence', () => {
  const plots = [{ name: 'Vigna casa' }, { name: 'Vigna alta' }, { name: 'Campo' }];

  it('takes the same name, whatever comes before it', () => {
    expect(named(plots, 'sulla vigna casa.')?.name).toBe('Vigna casa');
    expect(named(plots, 'nel campo')?.name).toBe('Campo');
    expect(named([{ name: 'Campo' }, { name: 'campo' }], 'Campo')).toBeNull();
  });

  it('never takes a similar name, but offers it', () => {
    expect(named(plots, 'vigna cassa')).toBeNull();
    expect(similarNames(plots, 'vigna cassa').map((p) => p.name)).toEqual(['Vigna casa']);
    expect(similarNames(plots, 'vigna').map((p) => p.name)).toEqual(['Vigna casa', 'Vigna alta']);
    expect(similarNames(plots, 'uliveto')).toEqual([]);
  });
});

const PRODUCTS = [
  { id: 'pr-1', name: 'Rame 20', registrationNumber: '12345' },
  { id: 'pr-2', name: 'Zolfo 80', registrationNumber: '54321' },
];

const said = (source: 'text' | 'label', fields: Record<string, string>): Proposal => ({
  source,
  values: Object.entries(fields).map(([field, text]) => ({ field, text, confidence: 0.95 })),
  provider: 'mistral',
  model: 'prova',
  inputHash: 'a'.repeat(64),
  ocrConfidence: source === 'label' ? 80 : null,
  ocrPages: source === 'label' ? 1 : 0,
});

function chat(sentence: Record<string, string>, label: Record<string, string> = {}, now?: Date) {
  const save: Mock<FieldBookPort['save']> = vi
    .fn<FieldBookPort['save']>()
    .mockResolvedValue({ id: 'r-1', title: 'Prova', state: 'IN_REVIEW', reasons: [] });
  const recordProposals = vi
    .fn<NonNullable<FieldBookPort['recordProposals']>>()
    .mockResolvedValue();
  const attach = vi.fn<NonNullable<FieldBookPort['attach']>>().mockResolvedValue();
  const port: FieldBookPort = {
    options: () =>
      Promise.resolve({
        kinds: FIELD_BOOK_RECORDS,
        plots: [
          { id: 'p-0', name: 'Campo', area: 5_000, crops: {} },
          { id: 'p-1', name: 'Vigna casa', area: 20_000, crops: {} },
        ],
        operators: [],
        equipment: [],
        ai: true,
      }),
    products: (_a, _k, q) =>
      Promise.resolve(
        PRODUCTS.filter(
          (p) => p.name.toLowerCase().includes(q.toLowerCase()) || p.registrationNumber.includes(q),
        ),
      ),
    save,
    propose: () => Promise.resolve(said('text', sentence)),
    readLabel: () => Promise.resolve(said('label', label)),
    recordProposals,
    attach,
  };
  const flow = new FieldBookFlow(
    new InMemoryConversationMemory(),
    port,
    now ? () => now : undefined,
  );
  const sent: Array<{ text: string; buttons: string[] }> = [];
  const reply = (text: string, o?: { buttons?: Array<{ label: string }> }) => {
    sent.push({ text, buttons: (o?.buttons ?? []).map((b) => b.label) });
    return Promise.resolve();
  };
  const ctx = {
    actor: { tenantId: 't-1', userId: 'u-1', role: 'MEMBER' as const, customPermissions: null },
    tenantName: 'Azienda di prova',
    via: 'telegram' as const,
    download: () => Promise.resolve(Buffer.from('foto')),
  };
  return {
    sent,
    save,
    recordProposals,
    attach,
    last: () => sent.at(-1)!,
    start: () => flow.start(ctx, 'treatment', reply),
    say: (text: string, sentAt?: Date) =>
      flow.answer({ ...ctx, ...(sentAt ? { sentAt } : {}) }, text, reply),
    photo: () =>
      flow.photo(
        ctx,
        {
          fileName: 'etichetta.jpg',
          ref: 'f-1',
          download: () => Promise.resolve(Buffer.from('x')),
        },
        reply,
      ),
    /** Answers «salta» until the summary. */
    async toSummary() {
      for (let i = 0; i < 10 && !sent.at(-1)!.text.includes('Riepilogo'); i++) {
        await flow.answer(ctx, 'salta', reply);
      }
    },
  };
}

describe('the chat of the field book with spoken Italian', () => {
  it('fills an entry from a sentence as it is said, on the day it was sent', async () => {
    // Read after midnight, sent the evening before.
    const c = chat(
      {
        plot: 'sulla vigna casa',
        crop: 'vite',
        date: 'stamattina',
        product: 'Rame 20',
        quantity: "due litri e mezzo all'ettaro",
        area: 'un ettaro e mezzo',
      },
      {},
      new Date('2026-04-11T06:00:00Z'),
    );
    await c.start();
    await c.say('descrivi');
    await c.say('frase di prova', new Date('2026-04-10T20:30:00Z'));
    await c.toSummary();
    await c.say('conferma');
    expect(c.save.mock.calls[0][1].data).toEqual({
      plot: 'Vigna casa',
      plotId: 'p-1',
      crop: 'vite',
      date: '2026-04-10',
      product: 'Rame 20',
      productId: 'pr-1',
      quantity: 2.5,
      unit: 'l_ha',
      area: 1.5,
    });
  });

  it('asks a plot named almost like one of the company, closest first', async () => {
    const c = chat({ plot: 'vigna cassa', crop: 'vite' });
    await c.start();
    await c.say('descrivi');
    await c.say('frase di prova');
    expect(c.last().text).toContain('Ho letto «vigna cassa»');
    expect(c.last().buttons.slice(0, 2)).toEqual(['Vigna casa', 'Campo']);
    await c.say('Vigna casa');
    expect(c.last().text).not.toContain('appezzamento');
  });

  it('says that a dose for the water is not the quantity', async () => {
    const c = chat({ plot: 'Campo', crop: 'mais', date: 'oggi', product: 'Rame 20' });
    await c.start();
    await c.say('descrivi');
    await c.say('frase di prova');
    await c.say('200 grammi per ettolitro');
    expect(c.last().text).toContain('non la dose per ettolitro');
    await c.say('due e mezzo');
    expect(c.last().text).toContain('In che unità?');
    await c.say("litri all'ettaro");
    await c.toSummary();
    expect(c.last().text).toContain('• Quantità: 2,5 l/ha');
  });

  it.each([
    { pick: 'Zolfo 80 (reg. 54321)', id: 'pr-2', from: 'label', attached: 1 },
    { pick: 'Rame 20 (reg. 12345)', id: 'pr-1', from: 'text', attached: 0 },
  ])('asks when sentence and label differ: $pick', async ({ pick, id, from, attached }) => {
    const c = chat(
      { plot: 'Campo', crop: 'mais', date: 'oggi', product: 'Rame 20', quantity: '2 kg' },
      { product: 'ZOLFO 80', registrationNumber: '54321' },
    );
    await c.start();
    await c.say('descrivi');
    await c.say('frase di prova');
    await c.photo();
    expect(c.sent.some((m) => m.text.includes('«Rame 20», ma l’etichetta è di «Zolfo 80»'))).toBe(
      true,
    );
    expect(c.last().buttons).toEqual([
      'Rame 20 (reg. 12345)',
      'Zolfo 80 (reg. 54321)',
      '✍️ Altro (scrivilo)',
      '❌ Annulla',
    ]);
    await c.say(pick);
    await c.toSummary();
    await c.say('conferma');
    expect(c.save.mock.calls[0][1].data.productId).toBe(id);
    expect(c.attach).toHaveBeenCalledTimes(attached);
    const kept = c.recordProposals.mock.calls[0][1].proposals.map((p) => [
      p.source,
      p.values.find((v) => v.field === 'product')?.kept,
    ]);
    expect(kept).toEqual([
      ['text', from === 'text'],
      ['label', from === 'label'],
    ]);
  });

  it('also when the product said is not in the catalog; neither can be chosen', async () => {
    const c = chat(
      { plot: 'Campo', crop: 'mais', date: 'oggi', product: 'Poltiglia' },
      { product: 'Rame 20' },
    );
    await c.start();
    await c.say('descrivi');
    await c.say('frase di prova');
    await c.photo();
    expect(c.last().text).toContain('indicano prodotti diversi');
    await c.say('altro');
    expect(c.last().text).toContain('scrivi il nome o il numero di registrazione');
    await c.say('Poltiglia mia');
    await c.toSummary();
    expect(c.last().text).toContain('Poltiglia mia (scritto a mano');
    await c.say('conferma');
    expect(c.attach).not.toHaveBeenCalled();
  });

  it('takes the label when the sentence says part of the same name', async () => {
    const c = chat(
      { plot: 'Campo', crop: 'mais', date: 'oggi', product: 'Rame' },
      { product: 'Rame 20' },
    );
    await c.start();
    await c.say('descrivi');
    await c.say('frase di prova');
    await c.photo();
    expect(c.sent.some((m) => m.text.includes('🤖 Dall’etichetta: Rame 20'))).toBe(true);
    expect(c.last().text).not.toContain('prodotti diversi');
  });
});

describe('when a message was sent', () => {
  it('comes from WhatsApp, and is left out when it is not a time', () => {
    const payload = (timestamp?: string) => ({
      entry: [
        {
          changes: [
            { value: { messages: [{ id: 'm', from: '39', type: 'text', timestamp, text: {} }] } },
          ],
        },
      ],
    });
    expect(parseWebhookPayload(payload('1775853000'))[0].sentAt).toEqual(
      new Date('2026-04-10T20:30:00Z'),
    );
    expect(parseWebhookPayload(payload('domani'))[0].sentAt).toBeUndefined();
    expect(parseWebhookPayload(payload())[0].sentAt).toBeUndefined();
  });
});
