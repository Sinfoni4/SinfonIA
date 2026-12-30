import { errorLabel } from '../../shared/errors.js';
import { log } from '../../shared/log.js';

import { ChatQueues } from './chat-queues.js';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
// A Bot API call that never answers must not block its caller (e.g. the outbox dispatcher).
const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
/** V2: chats served at the same time; the messages of one chat always go in order. */
export const MAX_CHATS_TOGETHER = 4;
/** How often new messages are asked for while others are still being handled. */
const BUSY_POLL_MS = 500;
const CONFIRM_TIMEOUT_MS = 5_000;

export type TelegramPhotoSize = {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
};

export type TelegramDocument = {
  file_id: string;
  file_unique_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
};

export type TelegramMessage = {
  message_id: number;
  date: number;
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  /** Fase c: voice and audio messages are transcribed; round video notes are only noticed. */
  voice?: { file_id: string; duration?: number; mime_type?: string; file_size?: number };
  audio?: {
    file_id: string;
    duration?: number;
    mime_type?: string;
    file_size?: number;
    file_name?: string;
  };
  video_note?: { file_id: string; duration?: number };
  chat: {
    id: number;
    type: string;
  };
  from?: {
    id: number;
    is_bot: boolean;
    first_name?: string;
    username?: string;
  };
};

/** A press on a button under a message (A2). */
export type TelegramCallbackQuery = {
  id: string;
  from: { id: number; is_bot: boolean };
  /** The message with the button; absent when it is too old. */
  message?: { message_id: number; chat: { id: number; type: string } };
  data?: string;
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
};

/** Buttons under a message (inline) or the menu at the bottom of the chat (reply keyboard). */
export type ReplyMarkup =
  | {
      inline_keyboard: Array<
        Array<{ text: string; callback_data: string } | { text: string; web_app: { url: string } }>
      >;
    }
  | {
      keyboard: Array<Array<{ text: string }>>;
      resize_keyboard?: boolean;
      is_persistent?: boolean;
    };

type TelegramResponse<T> = {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
};

/** Error returned by the Bot API; `retryAfterSeconds` is set on 429 (flood control). */
export class TelegramApiError extends Error {
  constructor(
    message: string,
    readonly errorCode: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'TelegramApiError';
  }
}

type Listener = (value: TelegramMessage | TelegramCallbackQuery | Error) => void | Promise<void>;

export type SendMessageOptions = {
  parse_mode?: 'HTML' | 'Markdown' | 'MarkdownV2';
  disable_web_page_preview?: boolean;
  disable_notification?: boolean;
  reply_markup?: ReplyMarkup;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TelegramClient {
  private readonly listeners = new Map<string, Set<Listener>>();
  private polling = false;
  /** The first update not concluded yet: Telegram delivers again from here after a crash. */
  private offset = 0;
  private confirmedOffset = 0;
  /** Updates received and not confirmed yet, in order: true once concluded. */
  private readonly received = new Map<number, boolean>();
  private readonly queues = new ChatQueues(MAX_CHATS_TOGETHER);
  private onConcluded: (() => void) | null = null;
  private abortController: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(private readonly token: string) {}

  on(event: 'message', listener: (message: TelegramMessage) => void | Promise<void>): this;
  on(
    event: 'callback_query',
    listener: (query: TelegramCallbackQuery) => void | Promise<void>,
  ): this;
  on(
    event: 'polling_error' | 'webhook_error' | 'error',
    listener: (error: Error) => void | Promise<void>,
  ): this;
  on(
    event: string,
    listener:
      | ((message: TelegramMessage) => void | Promise<void>)
      | ((query: TelegramCallbackQuery) => void | Promise<void>)
      | ((error: Error) => void | Promise<void>),
  ): this {
    const bucket = this.listeners.get(event) ?? new Set<Listener>();
    bucket.add(listener as Listener);
    this.listeners.set(event, bucket);
    return this;
  }

  off(event: string, listener: Listener): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  async sendMessage(
    chatId: number | string,
    text: string,
    options?: SendMessageOptions,
  ): Promise<TelegramMessage> {
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${this.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        ...options,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    return this.parseResult<TelegramMessage>('sendMessage', response);
  }

  /** Stops the loading sign on a pressed button; `text` shows a short notice. */
  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${this.token}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackQueryId, ...(text ? { text } : {}) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await this.parseResult<boolean>('answerCallbackQuery', response);
  }

  /** Removes the buttons under a message, so that an answer is given only once. */
  async clearInlineKeyboard(chatId: number | string, messageId: number): Promise<void> {
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${this.token}/editMessageReplyMarkup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: [] },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await this.parseResult<unknown>('editMessageReplyMarkup', response);
  }

  /** Sends a file (e.g. a CSV export) as a document. */
  async sendDocument(
    chatId: number | string,
    document: { filename: string; content: Buffer; mimeType: string },
    options: { caption?: string } = {},
  ): Promise<TelegramMessage> {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append(
      'document',
      new Blob([new Uint8Array(document.content)], { type: document.mimeType }),
      document.filename,
    );
    if (options.caption) {
      form.append('caption', options.caption);
    }

    const response = await fetch(`${TELEGRAM_API_BASE}/bot${this.token}/sendDocument`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return this.parseResult<TelegramMessage>('sendDocument', response);
  }

  private async parseResult<T>(method: string, response: Response): Promise<T> {
    const payload = (await response.json()) as TelegramResponse<T>;
    if (!response.ok || !payload.ok || !payload.result) {
      throw new TelegramApiError(
        `Telegram ${method} failed (${payload.error_code ?? response.status}): ${
          payload.description ?? 'unknown error'
        }`,
        payload.error_code ?? response.status,
        payload.parameters?.retry_after,
      );
    }
    return payload.result;
  }

  /** The bot itself: its username makes the t.me links of the personal invitations. */
  async getMe(): Promise<{ id: number; username?: string }> {
    const response = await fetch(`${TELEGRAM_API_BASE}/bot${this.token}/getMe`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return this.parseResult<{ id: number; username?: string }>('getMe', response);
  }

  async getFile(
    fileId: string,
  ): Promise<{ file_id: string; file_path?: string; file_size?: number }> {
    const response = await fetch(
      `${TELEGRAM_API_BASE}/bot${this.token}/getFile?file_id=${fileId}`,
      { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) },
    );
    const payload = (await response.json()) as TelegramResponse<{
      file_id: string;
      file_path?: string;
      file_size?: number;
    }>;
    if (!response.ok || !payload.ok || !payload.result) {
      throw new Error(`Telegram getFile failed: ${payload.description ?? 'unknown error'}`);
    }
    return payload.result;
  }

  async downloadFile(filePath: string): Promise<Buffer> {
    const response = await fetch(`${TELEGRAM_API_BASE}/file/bot${this.token}/${filePath}`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Telegram downloadFile failed: ${response.statusText}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  startPolling(): Promise<void> {
    if (this.polling) return this.loopPromise ?? Promise.resolve();

    this.polling = true;
    this.abortController = new AbortController();
    this.loopPromise = this.pollLoop().finally(() => {
      this.polling = false;
      this.abortController = null;
    });
    return this.loopPromise;
  }

  async stopPolling(): Promise<void> {
    this.polling = false;
    this.abortController?.abort();
    await this.loopPromise?.catch(() => undefined);
  }

  private async pollLoop(): Promise<void> {
    while (this.polling) {
      try {
        for (const update of await this.getUpdates()) this.accept(update);
        if (this.received.size > 0) await this.someConcluded();
      } catch (error: unknown) {
        if (!this.polling) break;
        await this.emit('polling_error', toError(error));
        await sleep(1_000);
      }
    }
    // What was received is concluded before stopping, and told to Telegram: otherwise the next
    // start would answer the same messages again.
    await this.queues.idle();
    await this.confirm();
  }

  /** Puts an update in the line of its chat, once: until it is confirmed it comes again. */
  private accept(update: TelegramUpdate): void {
    const id = update.update_id;
    // Below the offset: concluded while the request that brings it again was on its way.
    if (id < this.offset || this.received.has(id)) return;
    this.received.set(id, false);
    const chat =
      update.message?.chat.id ??
      update.callback_query?.message?.chat.id ??
      update.callback_query?.from.id;
    if (chat === undefined) {
      this.conclude(id);
      return;
    }
    this.queues.add(chat, async () => {
      try {
        if (update.message) await this.emit('message', update.message);
        if (update.callback_query) await this.emit('callback_query', update.callback_query);
      } finally {
        this.conclude(id);
      }
    });
  }

  private conclude(id: number): void {
    this.received.set(id, true);
    for (const [received, concluded] of this.received) {
      if (!concluded) break;
      this.received.delete(received);
      this.offset = Math.max(this.offset, received + 1);
    }
    this.onConcluded?.();
  }

  /**
   * A short pause while messages are being handled: Telegram answers at once with those, so asking
   * without a pause would be a busy loop. Ends early when one is concluded.
   */
  private async someConcluded(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      this.onConcluded = resolve;
      timer = setTimeout(resolve, BUSY_POLL_MS);
    });
    clearTimeout(timer);
    this.onConcluded = null;
  }

  private async confirm(): Promise<void> {
    if (this.offset <= this.confirmedOffset) return;
    try {
      // One update at most comes back, and it stays unconfirmed: the next start handles it.
      await this.getUpdates({
        timeout: 0,
        limit: 1,
        signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      log.warn({ error: errorLabel(toError(error)) }, 'Telegram updates not confirmed on stop');
    }
  }

  private async getUpdates(
    options: { timeout?: number; limit?: number; signal?: AbortSignal } = {},
  ): Promise<TelegramUpdate[]> {
    const offset = this.offset;
    const url = new URL(`${TELEGRAM_API_BASE}/bot${this.token}/getUpdates`);
    url.searchParams.set('timeout', String(options.timeout ?? 25));
    url.searchParams.set('offset', String(offset));
    if (options.limit) url.searchParams.set('limit', String(options.limit));

    const response = await fetch(url, {
      signal: options.signal ?? this.abortController?.signal,
    });
    const payload = (await response.json()) as TelegramResponse<TelegramUpdate[]>;

    if (!response.ok || !payload.ok || !Array.isArray(payload.result)) {
      throw new Error(
        `Telegram getUpdates failed (${payload.error_code ?? response.status}): ${
          payload.description ?? 'unknown error'
        }`,
      );
    }

    this.confirmedOffset = offset;
    return payload.result;
  }

  private async emit(
    event: string,
    value: TelegramMessage | TelegramCallbackQuery | Error,
  ): Promise<void> {
    const bucket = this.listeners.get(event);
    if (!bucket) return;

    for (const listener of bucket) {
      try {
        await listener(value);
      } catch (error: unknown) {
        if (event !== 'error') {
          await this.emit('error', toError(error));
        } else {
          log.error({ error: errorLabel(toError(error)) }, 'Telegram listener error');
        }
      }
    }
  }
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
