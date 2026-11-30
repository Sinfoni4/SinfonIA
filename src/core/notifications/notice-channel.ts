import { NotFoundError } from '../../data/errors/errors.js';
import { AuditService } from '../../data/services/audit.service.js';
import { withTransaction } from '../../data/transactions/transaction.js';

import type { NoticeChannel, PrismaClient } from '@prisma/client';

/**
 * Fase 2C-2: where a person wants the automatic notices (reminders, practice changes, requests)
 * when both Telegram and WhatsApp are linked. It belongs to the person, for every organization;
 * the chats themselves are linked and revoked from the profile as before.
 */

export const NOTICE_CHANNELS = [
  'ALL',
  'TELEGRAM',
  'WHATSAPP',
] as const satisfies readonly NoticeChannel[];

export async function getNoticeChannel(
  prisma: PrismaClient,
  userId: string,
): Promise<NoticeChannel> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { noticeChannel: true },
  });
  if (!user) throw new NotFoundError('User not found');
  return user.noticeChannel;
}

/** Changes it and records the change in the organization the person is working in. */
export async function setNoticeChannel(
  prisma: PrismaClient,
  input: { userId: string; tenantId: string; channel: NoticeChannel },
): Promise<NoticeChannel> {
  await withTransaction(prisma, async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: input.userId },
      select: { noticeChannel: true },
    });
    if (!user) throw new NotFoundError('User not found');
    if (user.noticeChannel === input.channel) return;
    await tx.user.update({
      where: { id: input.userId },
      data: { noticeChannel: input.channel },
    });
    await new AuditService(tx).logEvent({
      tenantId: input.tenantId,
      userId: input.userId,
      eventType: 'NOTICE_CHANNEL_CHANGED',
      payload: { from: user.noticeChannel, to: input.channel },
    });
  });
  return input.channel;
}
