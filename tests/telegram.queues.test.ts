/** V2: one line per chat, a few chats together, and Telegram told only of what is concluded. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_CHATS_TOGETHER,
  TelegramClient,
  type TelegramMessage,
} from '../src/interface/telegram/telegram.client.js';

type Update = { update_id: number; message?: object; callback_query?: object };

const update = (id: number, chat: number, text = 'ciao'): Update => ({
  update_id: id,
  message: {
    message_id: id,
    date: 0,
    text,
    chat: { id: chat, type: 'private' },
    from: { id: chat, is_bot: false },
  },
});

/** Telegram as it behaves: it gives again everything from the offset asked. */
function fakeTelegram(updates: Update[]) {
  const offsets: number[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL, init?: RequestInit) => {
      init?.signal?.throwIfAborted();
      const query = new URL(url).searchParams;
      const offset = Number(query.get('offset'));
      offsets.push(offset);
      const result = updates
        .filter((u) => u.update_id >= offset)
        .slice(0, Number(query.get('limit') ?? 100));
      if (result.length === 0) await new Promise((r) => setTimeout(r, 5));
      return { ok: true, status: 200, json: () => Promise.resolve({ ok: true, result }) };
    }),
  );
  return { updates, offsets };
}

/** A bot whose handling of each message ends when the test says so. */
function controlledBot() {
  const bot = new TelegramClient('123456:test-token');
  const started: number[] = [];
  const open = new Map<number, () => void>();
  bot.on('message', (m: TelegramMessage) => {
    started.push(m.message_id);
    return new Promise<void>((resolve) => open.set(m.message_id, resolve));
  });
  const finish = (id: number) => {
    const end = open.get(id);
    if (!end) throw new Error(`message ${id} is not being handled`);
    open.delete(id);
    end();
  };
  return { bot, started, finish };
}

const settle = () => new Promise((r) => setTimeout(r, 40));

describe('telegram updates, one line per chat (V2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('answers the others while one person waits for a slow reading', async () => {
    fakeTelegram([update(1, 10, 'foto'), update(2, 10), update(3, 20)]);
    const { bot, started, finish } = controlledBot();
    void bot.startPolling();
    await vi.waitFor(() => expect(started).toEqual([1, 3]));

    // The second message of the same person comes only after the first.
    finish(3);
    await settle();
    expect(started).toEqual([1, 3]);
    finish(1);
    await vi.waitFor(() => expect(started).toEqual([1, 3, 2]));
    finish(2);
    await bot.stopPolling();
  });

  it('sees who writes while a reading is going on', async () => {
    const telegram = fakeTelegram([update(1, 10, 'foto')]);
    const { bot, started, finish } = controlledBot();
    void bot.startPolling();
    await vi.waitFor(() => expect(started).toEqual([1]));
    telegram.updates.push(update(2, 20));
    await vi.waitFor(() => expect(started).toEqual([1, 2]), { timeout: 2000 });
    finish(1);
    finish(2);
    await bot.stopPolling();
  });

  it('serves a few chats together, the others in turn', async () => {
    const chats = Array.from({ length: MAX_CHATS_TOGETHER + 2 }, (_, i) => update(i + 1, 100 + i));
    fakeTelegram(chats);
    const { bot, started, finish } = controlledBot();
    void bot.startPolling();
    await vi.waitFor(() => expect(started).toHaveLength(MAX_CHATS_TOGETHER));
    await settle();
    expect(started).toHaveLength(MAX_CHATS_TOGETHER);
    finish(1);
    await vi.waitFor(() => expect(started).toHaveLength(MAX_CHATS_TOGETHER + 1));
    for (let id = 2; id <= chats.length; id++) {
      await vi.waitFor(() => finish(id));
    }
    await bot.stopPolling();
  });

  it('keeps the pressed buttons in the line of their chat', async () => {
    fakeTelegram([
      update(1, 10),
      {
        update_id: 2,
        callback_query: {
          id: 'q',
          from: { id: 10, is_bot: false },
          message: { message_id: 7, chat: { id: 10, type: 'private' } },
          data: 'b0',
        },
      },
    ]);
    const { bot, started, finish } = controlledBot();
    const pressed = vi.fn();
    bot.on('callback_query', pressed);
    void bot.startPolling();
    await vi.waitFor(() => expect(started).toEqual([1]));
    await settle();
    expect(pressed).not.toHaveBeenCalled();
    finish(1);
    await vi.waitFor(() => expect(pressed).toHaveBeenCalledOnce());
    await bot.stopPolling();
  });

  it('confirms to Telegram only what is concluded, and handles nothing twice', async () => {
    const { offsets } = fakeTelegram([update(1, 10), update(2, 20), update(3, 30)]);
    const { bot, started, finish } = controlledBot();
    void bot.startPolling();
    await vi.waitFor(() => expect(started).toEqual([1, 2, 3]));
    finish(2);
    finish(3);
    await settle();
    // The first is still open: a crash now would bring it back.
    expect(Math.max(...offsets)).toBeLessThanOrEqual(1);
    finish(1);
    await vi.waitFor(() => expect(Math.max(...offsets)).toBe(4));
    expect(started).toEqual([1, 2, 3]);
    await bot.stopPolling();
  });

  it('does not repeat a message concluded while a request was on its way', async () => {
    const telegram = fakeTelegram([update(1, 10)]);
    const { bot, started, finish } = controlledBot();
    void bot.startPolling();
    await vi.waitFor(() => expect(started).toEqual([1]));
    // The next request leaves with the first still open, and its answer comes after the end of it.
    const answer = fetch;
    vi.stubGlobal('fetch', async (url: URL, init?: RequestInit) => {
      const response = await answer(url, init);
      if (started.length === 1 && telegram.updates.length === 1) {
        telegram.updates.push(update(2, 20));
        finish(1);
        await settle();
      }
      return response;
    });
    await vi.waitFor(() => expect(started).toEqual([1, 2]), { timeout: 2000 });
    finish(2);
    await settle();
    expect(started).toEqual([1, 2]);
    await bot.stopPolling();
  });

  it('goes on after a message that fails, and after an update of another kind', async () => {
    const { offsets } = fakeTelegram([update(1, 10, 'rotto'), { update_id: 2 }, update(3, 10)]);
    const bot = new TelegramClient('123456:test-token');
    const handled: number[] = [];
    const errors = vi.fn();
    bot.on('error', errors);
    bot.on('message', (m: TelegramMessage) => {
      handled.push(m.message_id);
      if (m.text === 'rotto') throw new Error('prova');
    });
    void bot.startPolling();
    await vi.waitFor(() => expect(Math.max(...offsets)).toBe(4));
    expect(handled).toEqual([1, 3]);
    expect(errors).toHaveBeenCalledOnce();
    await bot.stopPolling();
  });

  it('ends what it is doing before stopping, and tells Telegram', async () => {
    const { offsets } = fakeTelegram([update(1, 10), update(2, 10)]);
    const { bot, started, finish } = controlledBot();
    void bot.startPolling();
    await vi.waitFor(() => expect(started).toEqual([1]));
    let stopped = false;
    const stop = bot.stopPolling().then(() => {
      stopped = true;
    });
    await settle();
    expect(stopped).toBe(false);
    finish(1);
    await vi.waitFor(() => finish(2));
    await stop;
    expect(offsets.at(-1)).toBe(3);
  });
});
