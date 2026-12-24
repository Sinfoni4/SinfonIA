import { parseIsoDate, toIsoDate } from '../compliance/compliance.dates.js';

import type { PlantProduct, Prisma } from '@prisma/client';

/**
 * SPE F6b: what the open data of the Ministry say of the authorization of a product, on a day.
 * It is shown and never blocks: after a revocation or an expiry there may be a period to use up
 * the stocks, which the data do not say.
 */
export type Authorization = Pick<
  PlantProduct,
  'authorization' | 'authorizationState' | 'authorizationExpiresOn' | 'revokedOn'
>;

export const AUTHORIZATION_SELECT = {
  authorization: true,
  authorizationState: true,
  authorizationExpiresOn: true,
  revokedOn: true,
} as const satisfies Prisma.PlantProductSelect;

export type AuthorizationProblem = {
  state: 'EXPIRED' | 'REVOKED' | 'SUSPENDED';
  /** The day it expired or was revoked, when the data say it. */
  since: string | null;
};

/** What was wrong with the authorization on a day (ISO); null when nothing is known to be. */
export function authorizationProblem(p: Authorization, day: string): AuthorizationProblem | null {
  if (!p.authorization) return null;
  const revoked = p.revokedOn ? toIsoDate(p.revokedOn) : null;
  const expires = p.authorizationExpiresOn ? toIsoDate(p.authorizationExpiresOn) : null;
  if (revoked ? day >= revoked : p.authorization === 'REVOKED') {
    return { state: 'REVOKED', since: revoked };
  }
  // The last day is still good.
  if (expires ? day > expires : p.authorization === 'EXPIRED') {
    return { state: 'EXPIRED', since: expires };
  }
  // The data say that it is suspended, not from when.
  return p.authorization === 'SUSPENDED' ? { state: 'SUSPENDED', since: null } : null;
}

const WORDS = { EXPIRED: 'scaduta', REVOKED: 'revocata', SUSPENDED: 'sospesa' } as const;

/** «autorizzazione scaduta il 30/11/2026», «autorizzazione revocata dal 14/07/1983». */
export function authorizationText({ state, since }: AuthorizationProblem): string {
  const day = since ? since.split('-').reverse().join('/') : null;
  return `autorizzazione ${WORDS[state]}${day ? ` ${state === 'EXPIRED' ? 'il' : 'dal'} ${day}` : ''}`;
}

/** The products with no problem on a day: the same rules as above, for a query. */
export function authorizedWhere(day: string): Prisma.PlantProductWhereInput {
  const date = parseIsoDate(day)!;
  return {
    OR: [
      { authorization: null },
      {
        authorization: { not: 'SUSPENDED' },
        AND: [
          {
            OR: [
              { revokedOn: { gt: date } },
              { revokedOn: null, NOT: { authorization: 'REVOKED' } },
            ],
          },
          {
            OR: [
              { authorizationExpiresOn: { gte: date } },
              { authorizationExpiresOn: null, NOT: { authorization: 'EXPIRED' } },
            ],
          },
        ],
      },
    ],
  };
}
