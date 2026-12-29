import { useEffect } from 'react';

/** V2: no answer from the server while opening. Tries again by itself when the line is back. */
export function UnreachablePage({ retry }: { retry: () => void }) {
  useEffect(() => {
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [retry]);
  return (
    <main className="auth">
      <section className="card auth-card" aria-labelledby="unreachable-title">
        <h1 id="unreachable-title">Servizio non raggiungibile</h1>
        <p role="alert">Controlla la connessione. Non serve accedere di nuovo.</p>
        <button type="button" onClick={retry}>
          Riprova
        </button>
      </section>
    </main>
  );
}
