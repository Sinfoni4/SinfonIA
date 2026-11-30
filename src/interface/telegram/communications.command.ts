import { permits } from '../../core/authz/authorization.service.js';
import {
  listReceived,
  openReceived,
  resolveReceivedCode,
} from '../../core/communications/communication.service.js';
import { NotFoundError } from '../../data/errors/errors.js';

import type { CustomPermissions } from '../../core/authz/permissions.js';
import type { PrismaClient, UserRole } from '@prisma/client';

/**
 * Fase 2D: in chat, «comunicazioni» lists what the networks sent and is still unread, «letto
 * ABCD1234» marks one as read (Telegram does not say when a message is read).
 */
export type CommunicationsCommand = { type: 'LIST' } | { type: 'READ'; code: string };

const LIST = /^(le\s+)?comunicazioni$/i;
const READ = /^letto\s+([0-9a-f]{6,36})$/i;

export function parseCommunicationsCommand(text: string): CommunicationsCommand | null {
  const value = text.trim();
  if (LIST.test(value)) return { type: 'LIST' };
  const read = READ.exec(value);
  return read?.[1] ? { type: 'READ', code: read[1] } : null;
}

const MAX_LISTED = 10;

export async function executeCommunicationsCommand(
  prisma: PrismaClient,
  command: CommunicationsCommand,
  ctx: {
    tenantId: string;
    userId: string;
    role: UserRole;
    customPermissions: CustomPermissions | null;
  },
): Promise<string> {
  if (!permits(ctx, 'communications.read')) {
    return 'ℹ️ Le comunicazioni delle reti le leggono le persone autorizzate della tua azienda.';
  }
  if (command.type === 'LIST') {
    const unread = await listReceived(prisma, ctx.tenantId, { unread: true, limit: MAX_LISTED });
    if (unread.length === 0) return '✅ Nessuna comunicazione da leggere.';
    return [
      '📣 Comunicazioni da leggere',
      '',
      ...unread.map(
        (c) =>
          `• ${c.network}: ${c.title}${c.confidential ? ' (riservata, leggila nell’app)' : ''}\n   codice ${c.shortId}`,
      ),
      '',
      'Dopo averla letta scrivi: letto <codice>',
    ].join('\n');
  }
  try {
    const id = await resolveReceivedCode(prisma, ctx.tenantId, command.code);
    // A confidential one is read in the app: seen in chat only by its title.
    const peek = await openReceived(prisma, {
      orgId: ctx.tenantId,
      id,
      userId: ctx.userId,
      markRead: false,
    });
    if (peek.confidential && !peek.readAt) {
      return '🔒 È una comunicazione riservata: aprila nell’app, nella pagina Comunicazioni.';
    }
    const opened = await openReceived(prisma, { orgId: ctx.tenantId, id, userId: ctx.userId });
    return `✅ Segnata come letta: «${opened.title}» di ${opened.network}.`;
  } catch (err: unknown) {
    if (err instanceof NotFoundError) {
      return '⚠️ Comunicazione non trovata. Scrivi «comunicazioni» per vedere i codici.';
    }
    throw err;
  }
}
