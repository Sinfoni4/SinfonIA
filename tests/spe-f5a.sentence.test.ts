import { describe, expect, it, vi } from 'vitest';

import { InMemoryConversationMemory } from '../src/interface/conversation/conversation.memory.js';
import {
  FieldBookFlow,
  type FieldBookPort,
} from '../src/interface/conversation/field-book.flow.js';
import {
  daySaid,
  looksLikeSentence,
  wholeAmount,
} from '../src/interface/conversation/field-book.parse.js';
import { FIELD_BOOK_RECORDS } from '../src/modules/sector-records.js';

import type { Proposal } from '../src/ai/field-book/field-book-extractor.js';

/** A whole sentence sent where the chat asks one thing (found on staging with voice messages). */

const YESTERDAY = 'Ieri ho trattato la vigna alta con rame di prova, due chili e mezzo per ettaro.';
const TODAY = 'Oggi ho dato rame di prova sulla vigna alta, tre etti per ettaro.';
const MONDAY = 'Lunedì ho trattato la vigna alta con rame di prova.';

describe('a sentence or an answer', () => {
  it.each([
    YESTERDAY,
    TODAY,
    MONDAY,
    'Oggi ho dato circa due chili per ettaro di rame di prova sulla vigna alta',
    'Oggi rame di prova sulla vigna alta, duecento grammi per ettolitro',
    'ieri trattato Vigna alta con Rame 20, 2,5 l/ha, operatore Anna',
    'Abbiamo già concimato il campo grande',
    'È stata irrigata la vigna casa',
  ])('«%s» is a sentence', (text) => {
    expect(looksLikeSentence(text)).toBe(true);
  });

  it.each([
    'Vigna alta',
    'sulla vigna di casa vecchia',
    'Campo dietro casa',
    'Letame del vicino',
    'Terreno di Sant’Andrea lato strada',
    '2 ha prato nord vecchio',
    'Prato stabile dietro la stalla nuova',
    'due chili e mezzo per ettaro',
    'due litri e mezzo all’ettaro',
    'tre giorni fa',
    'lunedì 12 marzo 2026',
    'Peronospora e oidio della vite',
    'Rame 20 WG blu da 10 kg',
    'ho trattato',
    'vigna nuova dell’altro ieri, zona l’argine',
  ])('«%s» is an answer', (text) => {
    expect(looksLikeSentence(text)).toBe(false);
  });
});

describe('what a copied piece leaves out', () => {
  it.each([
    ['tre etti', TODAY, 'tre etti per ettaro'],
    ['tre etti per ettaro', TODAY, 'tre etti per ettaro'],
    ['due chili', YESTERDAY, 'due chili e mezzo per ettaro'],
    ['3 etti', 'dato 3 etti di rame per ettaro', '3 etti per ettaro'],
    ['2 kg', 'rame, 2 kg/ha', '2 kg /ha'],
    ['200 grammi', 'rame, 200 grammi per ettolitro.', '200 grammi per ettolitro'],
    ['due chili per ettaro', 'dato circa due chili per ettaro', 'circa due chili per ettaro'],
    ['due chili', 'dato due chili circa', 'circa due chili'],
    ['due chili', 'dato due chili e 200 grammi', 'due chili e 200 grammi'],
    ['due chili', 'ieri ho dato due chili di rame', 'due chili'],
  ])('«%s» in «%s»', (piece, sentence, whole) => {
    expect(wholeAmount(piece, sentence)).toBe(whole);
  });

  it('is not guessed when «per ettaro» may be of another quantity', () => {
    expect(wholeAmount('due chili', 'due chili di rame in 300 litri per ettaro')).toBeNull();
  });

  it('takes the day only when the sentence says one', () => {
    expect(daySaid(TODAY)).toBe('Oggi');
    expect(daySaid('L’altro ieri ho trattato')).toBe('L’altro ieri');
    expect(daySaid(MONDAY)).toBeNull();
    expect(daySaid('Ieri o oggi ho trattato')).toBeNull();
    expect(daySaid('Ieri, 12 marzo, ho trattato')).toBeNull();
    expect(daySaid('Ho trattato la vigna')).toBeNull();
  });
});

/** An organization without plots and catalog, where any text is a name. */
function chat(
  read: Record<string, Record<string, string>>,
  { ai = true, plots = [] as string[] } = {},
) {
  const save = vi
    .fn<FieldBookPort['save']>()
    .mockResolvedValue({ id: 'r-1', title: 'Prova', state: 'DRAFT', reasons: [] });
  const propose = vi.fn((_a: unknown, _k: string, text: string): Promise<Proposal | null> => {
    const fields = read[text];
    return Promise.resolve(
      fields
        ? {
            source: 'text',
            values: Object.entries(fields).map(([field, t]) => ({
              field,
              text: t,
              confidence: 0.95,
            })),
            provider: 'mistral',
            model: 'prova',
            inputHash: 'a'.repeat(64),
            ocrConfidence: null,
            ocrPages: 0,
          }
        : null,
    );
  });
  const flow = new FieldBookFlow(
    new InMemoryConversationMemory(),
    {
      options: () =>
        Promise.resolve({
          kinds: FIELD_BOOK_RECORDS,
          plots: plots.map((name, i) => ({ id: `p-${i}`, name, area: 10_000, crops: {} })),
          operators: [],
          equipment: [],
          ai,
        }),
      products: () => Promise.resolve([]),
      save,
      propose,
    },
    () => new Date('2026-12-23T21:50:00Z'),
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
  };
  return {
    sent,
    save,
    propose,
    last: () => sent.at(-1)!,
    start: (kind: string | null = 'treatment') => flow.start(ctx, kind, reply),
    say: (text: string) => flow.answer(ctx, text, reply),
    async saved() {
      for (let i = 0; i < 12 && !sent.at(-1)!.text.includes('Riepilogo'); i++) {
        await flow.answer(ctx, 'salta', reply);
      }
      await flow.answer(ctx, 'salva come bozza', reply);
      return save.mock.calls[0]?.[1].data;
    },
  };
}

const READ = {
  [YESTERDAY]: { plot: 'la vigna alta', date: 'Ieri', quantity: 'due chili e mezzo per ettaro' },
  [TODAY]: { plot: 'sulla vigna alta', date: 'Oggi', quantity: 'tre etti per ettaro' },
};

describe('a whole sentence during an entry', () => {
  it('is read at once at the first question, without the button', async () => {
    const c = chat(READ);
    await c.start();
    await c.say(YESTERDAY);
    expect(c.propose).toHaveBeenCalledTimes(1);
    expect(c.sent.some((m) => m.text.includes('Ti ho proposto 3 campi'))).toBe(true);
    await c.say('vite');
    await c.say('rame di prova');
    expect(await c.saved()).toMatchObject({
      plot: 'la vigna alta',
      crop: 'vite',
      date: '2026-12-22',
      product: 'rame di prova',
      quantity: 2.5,
      unit: 'kg_ha',
    });
  });

  it('also where the company has plots to choose from', async () => {
    const c = chat(READ, { plots: ['Vigna alta', 'Campo'] });
    await c.start();
    await c.say(TODAY);
    await c.say('vite');
    await c.say('rame di prova');
    expect(await c.saved()).toMatchObject({ plotId: 'p-0', quantity: 0.3, unit: 'kg_ha' });
  });

  it('later is never saved as the answer: it fills only what is missing', async () => {
    const c = chat(READ);
    await c.start();
    await c.say('Campo');
    await c.say(TODAY);
    expect(c.last().text).toContain('non la risposta a «Coltura»');
    expect(c.last().buttons).toEqual([
      '✅ Usa la frase',
      '🌾 Nuova voce con questa frase',
      '✍️ Tienila come risposta',
      '❌ Annulla',
    ]);
    expect(c.propose).not.toHaveBeenCalled();
    await c.say('usa la frase');
    await c.say('mais');
    await c.say('rame di prova');
    expect(await c.saved()).toMatchObject({ plot: 'Campo', date: '2026-12-23', quantity: 0.3 });
  });

  it('a second sentence does not change what the first one said', async () => {
    const c = chat(READ);
    await c.start();
    await c.say(YESTERDAY);
    await c.say(TODAY);
    await c.say('usa la frase');
    await c.say('vite');
    await c.say('rame di prova');
    expect(await c.saved()).toMatchObject({ date: '2026-12-22', quantity: 2.5 });
  });

  it('can be answered with the short answer, or kept when the person wants it', async () => {
    const c = chat(READ);
    await c.start();
    await c.say('Campo');
    await c.say(MONDAY);
    await c.say('vite');
    expect(c.last().text).toContain('quando?');
    await c.say('oggi');
    await c.say(MONDAY);
    await c.say('tienila come risposta');
    expect(await c.saved()).toMatchObject({ plot: 'Campo', crop: 'vite', product: MONDAY });
  });

  it('where the day or the quantity is asked, cannot be kept', async () => {
    const c = chat(READ);
    await c.start();
    await c.say('Campo');
    await c.say('vite');
    await c.say(MONDAY);
    expect(c.last().buttons).toEqual([
      '✅ Usa la frase',
      '🌾 Nuova voce con questa frase',
      '❌ Annulla',
    ]);
    await c.say('tienila come risposta');
    expect(c.last().text).toContain('quando?');
  });

  it('without the AI is not saved as a name either', async () => {
    const c = chat(READ, { ai: false });
    await c.start();
    await c.say(YESTERDAY);
    expect(c.propose).not.toHaveBeenCalled();
    expect(c.last().buttons).toEqual(['✍️ Tienila come risposta', '❌ Annulla']);
    await c.say('Vigna alta');
    expect(c.last().text).toContain('Coltura');
  });

  it('sent before choosing the kind is kept, and read after the choice', async () => {
    const c = chat(READ);
    await c.start(null);
    await c.say(YESTERDAY);
    expect(c.last().text).toContain('Ho tenuto la frase');
    await c.say('Trattamento fitosanitario');
    expect(c.propose).toHaveBeenCalledTimes(1);
    expect(c.last().text).toContain('Coltura');
  });

  it('is the answer where a description is asked', async () => {
    const c = chat(READ);
    await c.start('observation');
    await c.say('Campo');
    await c.say('vite');
    await c.say('oggi');
    await c.say('Stato della coltura');
    expect(c.last().text).toContain('Cosa si è osservato');
    await c.say('Ho visto macchie sulle foglie basse');
    expect(await c.saved()).toMatchObject({ subject: 'Ho visto macchie sulle foglie basse' });
  });

  it('fills what the AI left out: the pieces copied on staging', async () => {
    const c = chat({
      [TODAY]: {
        plot: 'vigna alta',
        crop: 'vigna',
        product: 'rame di prova',
        quantity: 'tre etti',
        area: 'ettaro',
      },
    });
    await c.start();
    await c.say(TODAY);
    expect(c.last().text).toContain('ho capito «rame di prova»');
    expect(c.last().buttons).toEqual(['✍️ Usa «rame di prova»', '❌ Annulla']);
    await c.say('usa «rame di prova»');
    const data = await c.saved();
    expect(data).toMatchObject({
      date: '2026-12-23',
      quantity: 0.3,
      unit: 'kg_ha',
      product: 'rame di prova',
    });
    expect(data).not.toHaveProperty('area');
  });

  it('asks a quantity said with «circa», also when the AI leaves it out', async () => {
    const text = 'Oggi ho dato circa due chili per ettaro di rame di prova sulla vigna alta';
    const c = chat({
      [text]: { plot: 'vigna alta', crop: 'vite', quantity: 'due chili per ettaro' },
    });
    await c.start();
    await c.say(text);
    await c.say('rame di prova');
    expect(c.last().text).toContain('Quantità');
  });

  it('starts a new entry from the sentence, and leaves the one before unsaved', async () => {
    const c = chat(READ);
    await c.start();
    await c.say(YESTERDAY);
    await c.say(TODAY);
    await c.say('nuova voce con questa frase');
    expect(c.sent.some((m) => m.text.includes('Quella di prima non è stata registrata'))).toBe(
      true,
    );
    await c.say('vite');
    await c.say('rame di prova');
    expect(await c.saved()).toMatchObject({ date: '2026-12-23', quantity: 0.3, unit: 'kg_ha' });
    expect(c.save).toHaveBeenCalledTimes(1);
  });

  it('says why a dose for the water is not used', async () => {
    const text = 'Oggi rame di prova sulla vigna alta, duecento grammi per ettolitro';
    const c = chat({ [text]: { date: 'Oggi', quantity: 'duecento grammi per ettolitro' } });
    await c.start();
    await c.say(text);
    expect(c.sent.some((m) => m.text.includes('una dose per ettolitro'))).toBe(true);
    expect(await c.saved()).toBeUndefined();
  });
});
