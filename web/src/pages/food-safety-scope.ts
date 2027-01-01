import { createContext, useContext } from 'react';

import { useReachableArchive } from '@/hooks/use-reachable-archive';

/**
 * Fase 7C-1/7C-2: where the HACCP pages read and write. The company itself under /food-safety; a
 * CAA or a consultant with a delegation that covers «HACCP» under /grants/:grantId/food-safety,
 * with the archive of the company only when the delegation covers the documents too.
 */
export type FoodSafetyScope = {
  /** The API prefix of the routes. */
  base: string;
  /** The API path of the archive to choose documents from, or null when it is not reachable. */
  archive: string | null;
  /** The page of a document of the archive. */
  docLink: (id: string) => string;
  canManage: boolean;
  /** Fase 7C-2: the registers may be downloaded (a delegation needs «Esportare»). */
  canExport: boolean;
  /** Set for a delegate: the name of the company assisted. */
  delegatedFor: string | null;
};

export const OWN_FOOD_SCOPE: FoodSafetyScope = {
  base: '/food-safety',
  archive: '/documents',
  docLink: (id) => `/archivio/${id}`,
  canManage: true,
  canExport: true,
  delegatedFor: null,
};

export const FoodScopeContext = createContext<FoodSafetyScope>(OWN_FOOD_SCOPE);

export function useFoodScope(): FoodSafetyScope {
  return useReachableArchive(useContext(FoodScopeContext));
}
