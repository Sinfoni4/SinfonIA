import { allows } from '../api/client';
import { useSession } from '../session/session';

/** The archive of the own organization; through a delegation the path is another one. */
const OWN_ARCHIVE = '/documents';

/**
 * A4-1: where a module page chooses documents from. Without the permission to read the archive
 * there is nothing to choose: the page must not offer it, nor ask the server for it.
 */
export function useReachableArchive<T extends { archive: string | null }>(scope: T): T {
  const { state } = useSession();
  const closed =
    scope.archive === OWN_ARCHIVE && state.status === 'ready' && !allows(state.me, 'document.read');
  return closed ? { ...scope, archive: null } : scope;
}
