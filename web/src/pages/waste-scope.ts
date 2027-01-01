import { createContext, useContext } from 'react';

import { useReachableArchive } from '@/hooks/use-reachable-archive';

/**
 * Fase 7B-3: where the waste pages read and write. The company itself under /waste; a CAA or a
 * consultant with a delegation that covers «rifiuti» under /grants/:grantId/waste, with the
 * archive of the company only when the delegation covers the documents too.
 */
export type WasteScope = {
  /** The API prefix of the routes. */
  base: string;
  /** The API path of the archive to choose documents from, or null when it is not reachable. */
  archive: string | null;
  /** The page of a document of the archive. */
  docLink: (id: string) => string;
  canManage: boolean;
  canExport: boolean;
  /** Set for a delegate: the name of the company assisted. */
  delegatedFor: string | null;
};

export const OWN_WASTE_SCOPE: WasteScope = {
  base: '/waste',
  archive: '/documents',
  docLink: (id) => `/archivio/${id}`,
  canManage: true,
  canExport: true,
  delegatedFor: null,
};

export const WasteScopeContext = createContext<WasteScope>(OWN_WASTE_SCOPE);

export function useWasteScope(): WasteScope {
  return useReachableArchive(useContext(WasteScopeContext));
}
