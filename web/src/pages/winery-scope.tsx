import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext } from 'react';

import { describeWineryError } from '../api/winery';

import { useReachableArchive } from '@/hooks/use-reachable-archive';

/**
 * Fase 7D: where the cellar pages read and write. The company itself under /winery; a CAA or a
 * consultant with a delegation that covers «Cantina» under /grants/:grantId/winery, with the
 * archive of the company only when the delegation covers the documents too.
 */
export type WineryScope = {
  base: string;
  canManage: boolean;
  /** Fase 7D-3a: the files can be downloaded (a delegation needs «Esportare»). */
  canExport: boolean;
  delegatedFor: string | null;
  /** The API path of the archive to choose documents from, or null when it is not reachable. */
  archive: string | null;
  /** The page of a document of the archive. */
  docLink: (id: string) => string;
};

export const OWN_WINERY_SCOPE: WineryScope = {
  base: '/winery',
  canManage: true,
  canExport: true,
  delegatedFor: null,
  archive: '/documents',
  docLink: (id) => `/archivio/${id}`,
};

export const WineryScopeContext = createContext<WineryScope>(OWN_WINERY_SCOPE);

export const useWineryScope = (): WineryScope =>
  useReachableArchive(useContext(WineryScopeContext));

export const orNull = (v: string): string | null => v.trim() || null;

export function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeWineryError(error)}
    </p>
  );
}

export function Warnings({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul>
      {items.map((w) => (
        <li key={w} className="warn">
          {w}
        </li>
      ))}
    </ul>
  );
}

export function useWineryRefresh(): () => Promise<void> {
  const qc = useQueryClient();
  const { base } = useWineryScope();
  return () => qc.invalidateQueries({ queryKey: ['winery', base] });
}
