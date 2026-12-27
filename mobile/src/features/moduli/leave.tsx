import { useEffect } from 'react';
import { useBlocker } from 'react-router';

import type { RefObject } from 'react';

import { ModalDialog } from '@/design-system/ModalDialog';

/** Lasciando la pagina con dati non salvati si chiede prima, anche con «indietro» del telefono. */
export function LeaveGuard({ when, done }: { when: boolean; done: RefObject<boolean> }) {
  const blocker = useBlocker(() => when && !done.current);
  useEffect(() => {
    if (!when) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [when]);
  if (blocker.state !== 'blocked') return null;
  return <LeaveSheet onStay={() => blocker.reset()} onLeave={() => blocker.proceed()} />;
}

export function LeaveSheet({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  return (
    <ModalDialog labelledBy="uscita-titolo" variant="sheet" onClose={onStay}>
      <h2 id="uscita-titolo" className="modal__title">
        Esci senza salvare?
      </h2>
      <p className="modal__note">Quello che hai scritto si perde.</p>
      <button type="button" className="documenti-open" onClick={onStay}>
        Resta qui
      </button>
      <button type="button" className="documenti-back" onClick={onLeave}>
        Esci senza salvare
      </button>
    </ModalDialog>
  );
}
