import { sectorFeature } from '../../modules/registry.js';
import {
  isCollaborator,
  PermissionDeniedError,
  type Principal,
} from '../authz/authorization.service.js';
import { daysLeft, type DelegatedAccess } from '../delegation/delegation.service.js';
import { FeatureDisabledError } from '../features/features.js';
import { allUsableAccesses } from '../pac/pac-assisted.service.js';
import { recordReading } from '../pac/pac-dashboard.service.js';

import { latestArrival } from './collected-arrivals.service.js';
import {
  ARCHIVE,
  ARCHIVE_LABEL,
  collectedAccess,
  collectedPending,
  type CollectedAccess,
  type PendingModule,
} from './collected.service.js';

import type { PrismaClient } from '@prisma/client';

/**
 * M10e-2 (docs/mobile/PIANO_M10E.md): the companies the person follows through a delegation, one
 * line each: what is still to complete and when something last arrived, only in the modules the
 * usable delegations cover (choice 5a). Never the entries nor the people of the company: those are
 * opened through the delegation, with its own checks. D3/D4: a company without a delegation the
 * person can use now is not listed, not even by name.
 *
 * Reading a company is a use of its delegations, recorded in its log once a day.
 */

/** How many companies are read at the same time. */
const AT_ONCE = 5;
const ACTION = 'collected.followed';

export type FollowedModule = PendingModule & {
  /** The delegation that opens this module: a company may have given more than one. */
  grantId: string;
};

export type FollowedCompany = {
  orgId: string;
  name: string;
  /** The first of its delegations to end. */
  validUntil: string;
  daysLeft: number;
  total: number;
  /** What the delegations cover and the company uses: with nothing missing, no items. */
  modules: FollowedModule[];
  /** Covered by a delegation, but not on in the dashboard of the company. */
  off: string[];
  lastArrival: { at: string; moduleLabel: string } | null;
  /** The last arrival could not be read: said, never shown as «nothing arrived». */
  arrivalFailed: boolean;
};

/** The modules of «Dati raccolti» a delegation covers. */
function coveredModules(a: DelegatedAccess): string[] {
  return [
    ...a.registers,
    ...(a.foodSafety ? ['food_safety'] : []),
    ...(a.waste ? ['waste_records'] : []),
    ...(a.excise ? ['excise_refund'] : []),
    ...(a.winery ? ['winery'] : []),
    ...(a.pac ? ['pac_campaign'] : []),
    ...(a.documents ? [ARCHIVE] : []),
  ];
}

const labelOf = (id: string) => (id === ARCHIVE ? ARCHIVE_LABEL : (sectorFeature(id)?.label ?? id));

/** What a member of its staff would see of the company, cut down to what is delegated. */
async function delegatedReach(
  prisma: PrismaClient,
  userId: string,
  access: DelegatedAccess,
  covered: ReadonlySet<string>,
): Promise<CollectedAccess> {
  const { disabledFeatures } = await prisma.tenant.findUniqueOrThrow({
    where: { id: access.grantorOrgId },
    select: { disabledFeatures: true },
  });
  const principal: Principal = {
    tenantId: access.grantorOrgId,
    userId,
    role: 'OPERATOR',
    customPermissions: null,
    disabledFeatures,
    delegation: { grantId: access.grantId, operations: access.operations },
  };
  const none: CollectedAccess = {
    orgId: access.grantorOrgId,
    userId,
    modules: [],
    phoneOnly: [],
    confidential: false,
    attachments: false,
  };
  try {
    const all = await collectedAccess(prisma, principal);
    return { ...none, modules: all.modules.filter((m) => covered.has(m.id)) };
  } catch (err: unknown) {
    // Everything turned off for the company: nothing to read.
    if (err instanceof PermissionDeniedError || err instanceof FeatureDisabledError) return none;
    throw err;
  }
}

async function followed(
  prisma: PrismaClient,
  userId: string,
  accesses: DelegatedAccess[],
  onError: (module: string, err: unknown) => void,
  now: Date,
): Promise<FollowedCompany> {
  const first = accesses[0];
  // Each module through one delegation: the one that lasts longer.
  const through = new Map<string, DelegatedAccess>();
  for (const a of accesses) {
    for (const id of coveredModules(a)) {
      const seen = through.get(id);
      if (!seen || a.validUntil > seen.validUntil) through.set(id, a);
    }
  }
  const reach = await delegatedReach(prisma, userId, first, new Set(through.keys()));
  const used = [...new Set(reach.modules.map((m) => through.get(m.id)!))];
  for (const a of used) await recordReading(prisma, a, userId, now, ACTION);

  let arrivalFailed = false;
  const [pending, last] = await Promise.all([
    collectedPending(prisma, reach, onError, now),
    latestArrival(prisma, reach, (module, err) => {
      arrivalFailed = true;
      onError(module, err);
    }),
  ]);
  const validUntil = accesses.reduce(
    (min, a) => (a.validUntil < min ? a.validUntil : min),
    first.validUntil,
  );
  const on = new Set(reach.modules.map((m) => m.id));
  return {
    orgId: first.grantorOrgId,
    name: first.grantorName,
    validUntil: validUntil.toISOString(),
    daysLeft: daysLeft(validUntil, now),
    total: pending.total,
    modules: reach.modules.map((m) => ({
      ...(pending.modules.find((p) => p.id === m.id) ?? { ...m, items: [], failed: false }),
      grantId: through.get(m.id)!.grantId,
    })),
    off: [...through.keys()]
      .filter((id) => !on.has(id))
      .map(labelOf)
      .sort((a, b) => a.localeCompare(b, 'it')),
    lastArrival: last,
    arrivalFailed,
  };
}

/** The companies of the delegations the person can use now, by name. */
export async function followedCompanies(
  prisma: PrismaClient,
  principal: Principal,
  onError: (module: string, err: unknown) => void = () => undefined,
  now = new Date(),
): Promise<FollowedCompany[]> {
  // Choice 2a: the page is for the staff, whatever delegation a collaborator may be named in.
  if (isCollaborator(principal)) throw new PermissionDeniedError('grant.use');
  const accesses = await allUsableAccesses(
    prisma,
    { userId: principal.userId, orgId: principal.tenantId },
    now,
  );
  const byCompany = new Map<string, DelegatedAccess[]>();
  for (const a of accesses) {
    byCompany.set(a.grantorOrgId, [...(byCompany.get(a.grantorOrgId) ?? []), a]);
  }
  const companies = [...byCompany.values()];
  const out: FollowedCompany[] = [];
  for (let i = 0; i < companies.length; i += AT_ONCE) {
    out.push(
      ...(await Promise.all(
        companies
          .slice(i, i + AT_ONCE)
          .map((list) => followed(prisma, principal.userId, list, onError, now)),
      )),
    );
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'it', { numeric: true }));
}
