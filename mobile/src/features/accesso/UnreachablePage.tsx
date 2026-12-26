import { useEffect } from 'react';

import { AccessFrame } from './LoginPage';

import { useSession } from '@/session/session';

/** L'accesso resta valido: si riprova da soli quando torna la rete, o con il pulsante. */
export function UnreachablePage({ orgId }: { orgId: string }) {
  const { enter } = useSession();
  useEffect(() => {
    const retry = () => void enter(orgId);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [enter, orgId]);
  return (
    <AccessFrame title="Servizio non raggiungibile">
      <p className="access__hint" role="alert">
        Controlla la connessione. Non serve accedere di nuovo.
      </p>
      <button type="button" className="access__primary" onClick={() => void enter(orgId)}>
        Riprova
      </button>
    </AccessFrame>
  );
}
