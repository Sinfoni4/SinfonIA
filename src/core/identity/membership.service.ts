import { administratorWho, noticeRoleWhere } from '../authz/notice-audience.js';
import { parseCustomPermissions } from '../authz/permissions.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { CustomPermissions, Permission } from '../authz/permissions.js';
import type { ChannelType, UserRole } from '@prisma/client';

/**
 * Who a person is and where they belong (MF4): a chat account leads to one person through an
 * active channel identity; the person belongs to organizations through ACTIVE memberships. A
 * suspended or disabled person, or a suspended organization, gives no access.
 * docs/PROGETTO_FASE1_IDENTITA_SICUREZZA.md §2.
 */

export type MembershipOption = {
  tenantId: string;
  tenantName: string;
  role: UserRole;
  /** B2: the custom role of the membership, or null. */
  customPermissions: CustomPermissions | null;
};

export type ChannelMemberships = { userId: string; options: MembershipOption[] };

/** Thrown when a chat user belongs to several organizations and none is selected yet. */
export class OrganizationChoiceRequiredError extends Error {
  constructor(
    readonly userId: string,
    readonly options: MembershipOption[],
  ) {
    super('ORGANIZATION_CHOICE_REQUIRED');
    this.name = 'OrganizationChoiceRequiredError';
  }
}

const activeMembership = (orgId?: string) => ({
  status: 'ACTIVE' as const,
  org: { status: 'ACTIVE' as const },
  ...(orgId ? { orgId } : {}),
});

/** Active person and active memberships behind a chat account; null when not linked or disabled. */
export async function findChannelMemberships(
  prisma: PrismaLike,
  channel: ChannelType,
  externalId: string,
): Promise<ChannelMemberships | null> {
  const identity = await prisma.channelIdentity.findFirst({
    where: { channel, externalId: externalId.trim(), revokedAt: null, user: { status: 'ACTIVE' } },
    select: {
      userId: true,
      user: {
        select: {
          memberships: {
            where: activeMembership(),
            orderBy: { createdAt: 'asc' },
            select: {
              orgId: true,
              role: true,
              org: { select: { name: true } },
              customRole: { select: { permissions: true } },
            },
          },
        },
      },
    },
  });
  if (!identity) return null;
  return {
    userId: identity.userId,
    options: identity.user.memberships.map((m) => ({
      tenantId: m.orgId,
      tenantName: m.org.name,
      role: m.role,
      customPermissions: m.customRole ? parseCustomPermissions(m.customRole.permissions) : null,
    })),
  };
}

/** True when the person is an active member of an active organization. */
export async function isActiveMember(
  prisma: PrismaLike,
  tenantId: string,
  userId: string,
): Promise<boolean> {
  const row = await prisma.membership.findFirst({
    where: { ...activeMembership(tenantId), userId, user: { status: 'ACTIVE' } },
    select: { id: true },
  });
  return row !== null;
}

/**
 * External ids (Telegram chats, WhatsApp numbers) of the active ADMINs of an organization plus the
 * given extra users, through their active links, each once.
 */
export async function chatRecipients(
  prisma: PrismaLike,
  tenantId: string,
  channel: ChannelType,
  extraUserIds: string[] = [],
): Promise<string[]> {
  return chatRecipientsOf(prisma, tenantId, channel, {
    roles: ['ADMIN'],
    userIds: extraUserIds,
  });
}

/**
 * Who receives a chat message: active members with one of `roles`, and/or the given people. With
 * `reads`, only those of the roles who have that permission on the whole organization (A4-1).
 */
export type ChatAudience = { roles?: UserRole[]; userIds?: string[]; reads?: Permission };

const OTHER_CHANNEL: Record<ChannelType, ChannelType> = {
  TELEGRAM: 'WHATSAPP',
  WHATSAPP: 'TELEGRAM',
};

/**
 * Fase 2C-2: leaves out the people who prefer the other chat and have it linked. Who prefers a
 * chat they have not linked still gets the notice on the one they have: a notice is never lost.
 */
export function prefersChannel(channel: ChannelType) {
  const other = OTHER_CHANNEL[channel];
  return {
    NOT: {
      noticeChannel: other,
      channelIdentities: { some: { channel: other, revokedAt: null } },
    },
  };
}

/**
 * Fase 6A-2: external ids of the given active people through their active links, each once, with
 * no membership of the organization the message is about (a delegate). Who may receive it is
 * decided by the caller; the chat they prefer is respected.
 */
export async function peopleChatIds(
  prisma: PrismaLike,
  userIds: readonly string[],
  channel: ChannelType,
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await prisma.channelIdentity.findMany({
    where: {
      channel,
      revokedAt: null,
      user: { id: { in: [...userIds] }, status: 'ACTIVE', ...prefersChannel(channel) },
    },
    orderBy: { createdAt: 'asc' },
    select: { externalId: true },
  });
  return [...new Set(rows.map((r) => r.externalId))];
}

/**
 * External ids of the chosen active members of an organization, through their active links, each
 * once. Checked at delivery time: a lost role, membership or link stops the message.
 */
export async function chatRecipientsOf(
  prisma: PrismaLike,
  tenantId: string,
  channel: ChannelType,
  audience: ChatAudience,
): Promise<string[]> {
  const who = [
    ...(audience.roles ?? []).map((role) => noticeRoleWhere(role, audience.reads)),
    ...(audience.userIds?.length ? [{ userId: { in: audience.userIds } }] : []),
  ];
  if (who.length === 0) return [];
  const rows = await prisma.channelIdentity.findMany({
    where: {
      channel,
      revokedAt: null,
      user: {
        status: 'ACTIVE',
        memberships: { some: { ...activeMembership(tenantId), OR: who } },
        ...prefersChannel(channel),
      },
    },
    orderBy: { createdAt: 'asc' },
    select: { externalId: true },
  });
  return [...new Set(rows.map((r) => r.externalId))];
}

/**
 * Chat accounts that receive the scheduled export (D5b option b): active ADMINs of an active
 * organization who chose it and may still export every practice, through an active link. Checked at
 * every delivery, so a lost role, permission, membership or link stops it.
 */
export async function scheduledExportRecipients(
  prisma: PrismaLike,
  tenantId: string,
  channel: ChannelType,
): Promise<Array<{ userId: string; externalId: string }>> {
  const rows = await prisma.channelIdentity.findMany({
    where: {
      channel,
      revokedAt: null,
      user: {
        status: 'ACTIVE',
        memberships: {
          some: {
            ...activeMembership(tenantId),
            ...administratorWho('practice.export'),
            scheduledExportSince: { not: null },
          },
        },
        ...prefersChannel(channel),
      },
    },
    orderBy: { createdAt: 'asc' },
    select: { userId: true, externalId: true },
  });
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.externalId) && seen.add(r.externalId));
}

/**
 * Adds a person to an organization through a legacy invite code. A revoked or suspended
 * membership is never reactivated this way: returns false.
 */
export async function joinWithLegacyInvite(
  prisma: PrismaLike,
  tenantId: string,
  userId: string,
): Promise<boolean> {
  const existing = await prisma.membership.findUnique({
    where: { userId_orgId: { userId, orgId: tenantId } },
    select: { status: true },
  });
  if (existing) return existing.status === 'ACTIVE';
  await prisma.membership.create({ data: { userId, orgId: tenantId, role: 'MEMBER' } });
  return true;
}
