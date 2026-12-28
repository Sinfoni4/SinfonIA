import { sectorFeature } from '../../modules/registry.js';
import {
  auditDelegatedUse,
  daysLeft,
  resolveDelegatedAccess,
  type DelegatedAccess,
} from '../delegation/delegation.service.js';

import { criticalBlockers } from './pac-blockers.js';
import { listCampaigns } from './pac-campaign.service.js';
import { requirePac } from './pac-interventions.js';

import type { PrismaLike } from '../../data/types/prisma.js';
import type { GrantOperation, PacCampaignState } from '@prisma/client';

/**
 * Fase 6A-1: the companies a CAA (or any organization that received delegations) assists, for the
 * person asking: only the delegations they can use now, one line per company. For a delegation
 * that covers the CAP campaigns, the campaign of this year (or the latest one) with its state and
 * how many items still block «pronta». Reading a campaign is recorded in the log of the company,
 * as any other use of the delegation.
 */

export type AssistedCampaign = {
  id: string;
  year: number;
  state: PacCampaignState;
  stateLabel: string;
  interventions: number;
  area: number;
  /** Items that still lack a critical evidence with a verified document (Fase 5D-1). */
  blockers: number;
};

export type AssistedCompany = {
  grantId: string;
  orgId: string;
  name: string;
  validUntil: Date;
  daysLeft: number;
  operations: GrantOperation[];
  pac: boolean;
  documents: boolean;
  land: boolean;
  profile: boolean;
  registers: Array<{ id: string; label: string }>;
  /** The delegation covers the campaigns but the company has not turned them on. */
  pacOff: boolean;
  campaign: AssistedCampaign | null;
};

const ITALIAN_YEAR = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' });

/** The usable delegation of each company: the one that covers the campaigns, else the latest. */
function onePerCompany(accesses: DelegatedAccess[]): DelegatedAccess[] {
  const best = new Map<string, DelegatedAccess>();
  for (const a of accesses) {
    const seen = best.get(a.grantorOrgId);
    if (
      !seen ||
      (a.pac && !seen.pac) ||
      (a.pac === seen.pac && a.validUntil.getTime() > seen.validUntil.getTime())
    ) {
      best.set(a.grantorOrgId, a);
    }
  }
  return [...best.values()];
}

/** Every delegation the person can use now (READ): a company may have given more than one. */
export async function allUsableAccesses(
  db: PrismaLike,
  input: { userId: string; orgId: string },
  now = new Date(),
): Promise<DelegatedAccess[]> {
  const grants = await db.accessGrant.findMany({
    where: {
      status: 'ACTIVE',
      validFrom: { lte: now },
      validUntil: { gt: now },
      OR: [{ granteeUserId: input.userId }, { granteeOrgId: input.orgId }],
    },
    select: { id: true },
  });
  const accesses: DelegatedAccess[] = [];
  for (const g of grants) {
    try {
      accesses.push(
        await resolveDelegatedAccess(db, {
          grantId: g.id,
          userId: input.userId,
          currentOrgId: input.orgId,
          operation: 'READ',
        }),
      );
    } catch {
      // Not usable by this person (not a beneficiary, delegations turned off, …).
    }
  }
  return accesses;
}

/**
 * The delegations the person can use now (READ), one per company: the one that covers the
 * campaigns, else the latest. Shared with the dashboard of Fase 6C.
 */
export async function usableAccesses(
  db: PrismaLike,
  input: { userId: string; orgId: string },
  now = new Date(),
): Promise<DelegatedAccess[]> {
  return onePerCompany(await allUsableAccesses(db, input, now));
}

export async function listAssistedCompanies(
  db: PrismaLike,
  input: { userId: string; orgId: string },
  now = new Date(),
): Promise<AssistedCompany[]> {
  const usable = await usableAccesses(db, input, now);
  const year = Number(ITALIAN_YEAR.format(now));
  const out: AssistedCompany[] = [];
  for (const access of usable) {
    let campaign: AssistedCampaign | null = null;
    let pacOff = false;
    if (access.pac) {
      try {
        await requirePac(db, access.grantorOrgId);
      } catch {
        pacOff = true;
      }
    }
    if (access.pac && !pacOff) {
      const campaigns = await listCampaigns(db, access.grantorOrgId);
      const chosen = campaigns.find((c) => c.year === year) ?? campaigns[0];
      if (chosen) {
        const blockers = await criticalBlockers(db, access.grantorOrgId, chosen.id);
        campaign = {
          id: chosen.id,
          year: chosen.year,
          state: chosen.state,
          stateLabel: chosen.stateLabel,
          interventions: chosen.interventions,
          area: chosen.area,
          blockers: blockers.length,
        };
      }
      await auditDelegatedUse(db, access, input.userId, 'pac.assisted');
    }
    out.push({
      grantId: access.grantId,
      orgId: access.grantorOrgId,
      name: access.grantorName,
      validUntil: access.validUntil,
      daysLeft: daysLeft(access.validUntil, now),
      operations: access.operations,
      pac: access.pac,
      documents: access.documents,
      land: access.land,
      profile: access.profile,
      registers: access.registers.map((id) => ({ id, label: sectorFeature(id)?.label ?? id })),
      pacOff,
      campaign,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'it'));
}
