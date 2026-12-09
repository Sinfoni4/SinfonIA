import { AuditService } from '../../data/services/audit.service.js';

import type { PrismaLike } from '../../data/types/prisma.js';

/**
 * Fase 6B (spec «PAC Ready + Quaderno Digitale», §2: «audit delle consultazioni sensibili»): the
 * events that record who looked at sensitive data, when and from which channel, never the data.
 * «Attività» shows them under the filter «Consultazioni».
 */
export const CONSULTATION_EVENTS = [
  'COMPANY_IDENTIFIERS_VIEWED',
  'DELEGATED_ACCESS',
  'DOCUMENT_RESERVED_OPENED',
  'DOCUMENT_LIST_EXPORTED',
  'AUDIT_LOG_VIEWED',
  'USAGE_EXPORTED',
  'PAC_DOSSIER_EXPORTED',
  'PAC_CASE_EXPORTED',
  'PAC_PACKAGE_RECEIVED',
] as const;

export type ConsultationEvent = (typeof CONSULTATION_EVENTS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Records a consultation by a person of the organization. With `oncePerDay`, a second one of the
 * same kind by the same person in the last 24 hours is not recorded again (reading the activity
 * log page by page must not fill it).
 */
export async function recordConsultation(
  prisma: PrismaLike,
  who: { tenantId: string; userId: string },
  eventType: ConsultationEvent,
  payload: Record<string, string | number | boolean> = {},
  options: { oncePerDay?: boolean; channel?: string; now?: Date } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  if (options.oncePerDay) {
    const recent = await prisma.auditLog.findFirst({
      where: {
        tenantId: who.tenantId,
        userId: who.userId,
        eventType,
        createdAt: { gt: new Date(now.getTime() - DAY_MS) },
      },
      select: { id: true },
    });
    if (recent) return;
  }
  await new AuditService(prisma).logEvent({
    tenantId: who.tenantId,
    userId: who.userId,
    eventType,
    payload: { ...payload, channel: options.channel ?? 'dashboard' },
  });
}
