import { csvCell } from '../../shared/csv.js';
import { recordUsage } from '../usage/usage.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { ChannelType } from '@prisma/client';

/**
 * Fase 2C: the log of the notices sent. One line per attempt to reach one recipient: the kind of
 * notice, the person (found from the chat account), the channel and how it went. Never the text,
 * never the chat identifier: the log says that a notice went, not what it said.
 */

export type SendOutcome = 'SENT' | 'RETRY' | 'FAILED' | 'DEFERRED';

export type SendLogEntry = {
  tenantId: string;
  outboxMessageId: string;
  eventType: string;
  /** The delivery target, e.g. `telegram:123` or `webhook`. */
  target: string;
  outcome: SendOutcome;
  error?: string | null;
};

/** What the dispatcher needs to write the log. */
export interface SendLogWriter {
  record(entries: SendLogEntry[]): Promise<void>;
}

const CHAT_CHANNELS: Record<string, ChannelType> = {
  telegram: 'TELEGRAM',
  whatsapp: 'WHATSAPP',
};

/** The channel of a target: the part before «:» (`telegram:123` → telegram). */
export function channelOf(target: string): string {
  const i = target.indexOf(':');
  return (i === -1 ? target : target.slice(0, i)).toLowerCase();
}

/** A3-3: an email to a person is named by their id, never by the address (`email:<id>`). */
const PERSON_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const MAX_ERROR = 300;

export class NotificationLogService implements SendLogWriter {
  constructor(private readonly prisma: PrismaLike) {}

  async record(entries: SendLogEntry[]): Promise<void> {
    if (entries.length === 0) return;
    // The person behind each chat account, looked up once for the whole batch.
    const byChannel = new Map<ChannelType, Set<string>>();
    for (const e of entries) {
      const channel = CHAT_CHANNELS[channelOf(e.target)];
      const id = e.target.slice(e.target.indexOf(':') + 1);
      if (!channel || !id) continue;
      if (!byChannel.has(channel)) byChannel.set(channel, new Set());
      byChannel.get(channel)!.add(id);
    }
    const people = new Map<string, string>();
    for (const [channel, ids] of byChannel) {
      const rows = await this.prisma.channelIdentity.findMany({
        where: { channel, externalId: { in: [...ids] }, revokedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { externalId: true, userId: true },
      });
      for (const r of rows) {
        const key = `${channel}:${r.externalId}`;
        if (!people.has(key)) people.set(key, r.userId);
      }
    }
    await this.prisma.notificationLog.createMany({
      data: entries.map((e) => {
        const channel = channelOf(e.target);
        const chat = CHAT_CHANNELS[channel];
        const id = e.target.slice(e.target.indexOf(':') + 1);
        return {
          tenantId: e.tenantId,
          outboxMessageId: e.outboxMessageId,
          eventType: e.eventType,
          channel,
          userId: chat
            ? (people.get(`${chat}:${id}`) ?? null)
            : channel === 'email' && PERSON_ID.test(id)
              ? id
              : null,
          outcome: e.outcome,
          error: e.error ? e.error.slice(0, MAX_ERROR) : null,
        };
      }),
    });
    // Fase 2E-2: each notice delivered counts once (the key holds the target: a retry of the same
    // message to the same person is not counted again).
    await recordUsage(
      this.prisma,
      entries
        .filter((e) => e.outcome === 'SENT')
        .map((e) => ({
          key: `notice:${e.outboxMessageId}:${e.target}`,
          tenantId: e.tenantId,
          kind: 'NOTIFICATION_SENT' as const,
        })),
    );
  }
}

/** Fase 2C-2: deletes the lines older than `before`; returns how many. */
export async function deleteNotificationLogBefore(
  prisma: PrismaLike,
  before: Date,
): Promise<number> {
  const { count } = await prisma.notificationLog.deleteMany({
    where: { createdAt: { lt: before } },
  });
  return count;
}

export type NotificationLogRow = {
  id: string;
  eventType: string;
  channel: string;
  outcome: SendOutcome;
  error: string | null;
  createdAt: Date;
  user: { id: string; email: string } | null;
};

/** The latest lines of an organization, newest first, with optional filters. */
export async function listNotificationLog(
  prisma: PrismaLike,
  tenantId: string,
  query: {
    limit?: number;
    /** The most rows one call may ask for (200; more for the CSV). */
    max?: number;
    outcome?: SendOutcome;
    channel?: string;
    before?: Date;
  } = {},
): Promise<NotificationLogRow[]> {
  const rows = await prisma.notificationLog.findMany({
    where: {
      tenantId,
      ...(query.outcome ? { outcome: query.outcome } : {}),
      ...(query.channel ? { channel: query.channel } : {}),
      ...(query.before ? { createdAt: { lt: query.before } } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: Math.min(Math.max(query.limit ?? 50, 1), query.max ?? 200),
    select: {
      id: true,
      eventType: true,
      channel: true,
      userId: true,
      outcome: true,
      error: true,
      createdAt: true,
    },
  });
  const userIds = [...new Set(rows.map((r) => r.userId).filter((u): u is string => !!u))];
  const users = userIds.length
    ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, email: true },
      })
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  return rows.map((r) => ({
    id: r.id,
    eventType: r.eventType,
    channel: r.channel,
    outcome: r.outcome as SendOutcome,
    error: r.error,
    createdAt: r.createdAt,
    user: r.userId ? (byId.get(r.userId) ?? null) : null,
  }));
}

/** What each notice is, in Italian (for the dashboard and the CSV). */
export const NOTICE_LABELS: Record<string, string> = {
  COMPLIANCE_DEADLINE_REMINDER: 'Promemoria di una scadenza',
  // Fase 2C-2: a «sollecito» is a reminder of a deadline still open after its date; the log keeps
  // the kind of event, so both read «Promemoria di una scadenza».
  PRACTICE_STATUS_CHANGED: 'Cambio di stato di una pratica',
  PRACTICE_ASSIGNED: 'Pratica assegnata',
  PRACTICE_HOLDER_SET: 'Pratica aperta per una persona',
  PRACTICE_EXPORT_GENERATED: 'Export delle pratiche',
  DOCUMENT_REQUESTED: 'Richiesta di un documento',
  DOCUMENT_REQUEST_DUE: 'Promemoria di una richiesta',
  DOCUMENT_REQUEST_FULFILLED: 'Documento ricevuto',
  ATTACHMENT_REJECTED: 'Documento rifiutato',
  ATTACHMENT_READ: 'Documento letto',
  ASSISTANCE_REQUESTED: 'Richiesta di assistenza',
  ASSISTANCE_UPDATED: 'Assistenza aggiornata',
  GRANT_EXPIRING: 'Delega in scadenza',
  COMMUNICATION_SENT: 'Comunicazione di una rete',
  COMMUNICATION_REPLIED: 'Risposta a una comunicazione',
  ADMINISTRATOR_NAMED: 'Amministratore nominato dalla piattaforma',
  PLATFORM_ACCESS: 'Accesso di SinfonIA',
  USAGE_QUOTA_REACHED: 'Quota dei consumi',
  PAC_CHECKLIST_CHANGED: 'Checklist PAC cambiata',
  PAC_REQUEST_OPENED: 'Richiesta su una campagna PAC',
  PAC_REQUEST_DUE: 'Promemoria di una richiesta PAC',
  PAC_REQUEST_ANSWERED: 'Risposta a una richiesta PAC',
  PAC_CASE_OPENED: 'Anomalia PAC aperta dalla delega',
  GRANT_APPLICATION_STATE: 'Domanda di contributo aggiornata',
  PAC_CASE_ASSIGNED: 'Anomalia PAC affidata',
  PAC_CASE_CLOSED: 'Anomalia PAC chiusa',
  PAC_CASE_REOPENED: 'Anomalia PAC riaperta',
  GRANT_CALL_PUBLISHED: 'Nuovo bando',
};

export const OUTCOME_LABELS: Record<SendOutcome, string> = {
  SENT: 'inviato',
  RETRY: 'da riprovare',
  FAILED: 'non inviato',
  DEFERRED: 'rimandato (fascia di silenzio)',
};

export const CHANNEL_LABELS: Record<string, string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  webhook: 'Webhook',
  email: 'Email',
};

const CSV_DATE = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  dateStyle: 'short',
  timeStyle: 'short',
});

const BOM = String.fromCharCode(0xfeff);

/** The log as CSV: when, what, who, channel, outcome; never the text of a notice. */
export function notificationLogCsv(rows: NotificationLogRow[]): string {
  const lines = [['Data', 'Avviso', 'Persona', 'Canale', 'Esito', 'Errore'].map(csvCell).join(';')];
  for (const r of rows) {
    lines.push(
      [
        CSV_DATE.format(r.createdAt),
        NOTICE_LABELS[r.eventType] ?? r.eventType,
        r.user?.email ?? '',
        CHANNEL_LABELS[r.channel] ?? r.channel,
        OUTCOME_LABELS[r.outcome] ?? r.outcome,
        r.error ?? '',
      ]
        .map(csvCell)
        .join(';'),
    );
  }
  // A byte order mark first, so that a spreadsheet reads the accents.
  return BOM + lines.join('\r\n') + '\r\n';
}
