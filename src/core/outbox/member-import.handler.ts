import { InvitationError } from '../identity/login.service.js';
import { importInvitationNote, MEMBER_IMPORT_INVITATION } from '../network/member-import.js';

import { DeliveryError } from './outbox.delivery.js';

import type { OutboxDelivery, OutboxEventHandler } from './outbox.delivery.js';
import type { ClaimedOutboxMessage } from '../../data/repositories/outbox.repository.js';
import type { LoginService } from '../identity/login.service.js';
import type { PrismaClient } from '@prisma/client';

/**
 * Fase IMP-2: the invitation of the referent of a company created by an import, sent from the
 * queue at the pace set by the import. It is a normal invitation as first administrator (7 days,
 * single use), with a few lines on who registered the company and what to do next.
 *
 * Nothing goes out once the company has a member or is no longer active, and a new attempt
 * withdraws the invitation of the previous one, so a single link is valid at a time.
 */
export class MemberImportInvitationHandler implements OutboxEventHandler {
  readonly eventType = MEMBER_IMPORT_INVITATION;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly login: Pick<LoginService, 'createInvitation'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  resolveDeliveries(message: ClaimedOutboxMessage): Promise<OutboxDelivery[]> {
    const { importCompanyId } = (message.payload ?? {}) as { importCompanyId?: string };
    return Promise.resolve([
      {
        target: `email:import:${importCompanyId ?? 'none'}`,
        send: () => this.send(message.tenantId, importCompanyId),
      },
    ]);
  }

  private async send(tenantId: string, importCompanyId: string | undefined): Promise<void> {
    if (!importCompanyId) return;
    const row = await this.prisma.memberImportCompany.findUnique({
      where: { id: importCompanyId },
      select: {
        id: true,
        orgId: true,
        email: true,
        created: true,
        withdrawnAt: true,
        manager: { select: { id: true, name: true, type: true } },
        memberImport: { select: { createdBy: true } },
        org: {
          select: {
            status: true,
            _count: { select: { memberships: { where: { status: 'ACTIVE' } } } },
          },
        },
      },
    });
    if (
      !row ||
      row.orgId !== tenantId ||
      !row.created ||
      row.withdrawnAt ||
      !row.email ||
      !row.memberImport.createdBy ||
      row.org.status !== 'ACTIVE' ||
      row.org._count.memberships > 0
    ) {
      return;
    }
    await this.prisma.invitation.updateMany({
      where: { orgId: row.orgId, email: row.email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: this.now() },
    });
    try {
      await this.login.createInvitation(
        row.orgId,
        row.email,
        'ADMIN',
        { userId: row.memberImport.createdBy, organization: row.manager.name },
        importInvitationNote(row.manager),
      );
    } catch (err) {
      const permanent = err instanceof InvitationError;
      await this.prisma.memberImportCompany.update({
        where: { id: row.id },
        data: {
          emailStatus: 'FAILED',
          emailError: permanent ? err.message : 'Invio non riuscito, nuovo tentativo in corso',
        },
      });
      if (permanent) throw new DeliveryError(err.message, { permanent: true });
      throw err;
    }
    await this.prisma.memberImportCompany.update({
      where: { id: row.id },
      data: { emailStatus: 'SENT', emailError: null, sentAt: this.now() },
    });
  }
}
