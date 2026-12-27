import { useRef } from 'react';

import { featureOn, type Me } from '@/api/http';
import { allows } from '@/api/practices';
import { useSession } from '@/session/session';

/** Se la persona può mettere una foto nell'archivio dei documenti. */
export const canArchive = (me: Me) => featureOn(me, 'documents') && allows(me, 'document.create');

/**
 * Mette un file nell'archivio e ne dà l'identificativo. Se poi il collegamento non riesce,
 * riprovando lo stesso file non si carica due volte.
 */
export function useArchive(hint: string) {
  const { api } = useSession();
  const done = useRef<{ file: File; id: string } | null>(null);
  return async (file: File, again: boolean): Promise<string> => {
    if (done.current?.file === file) return done.current.id;
    const form = new FormData();
    form.append('hint', hint);
    form.append('file', file);
    const saved = await api<{ id: string }>(`/documents${again ? '?allowDuplicate=true' : ''}`, {
      method: 'POST',
      form,
    });
    done.current = { file, id: saved.id };
    return saved.id;
  };
}
