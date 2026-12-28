import { AccessFrame } from '@/features/accesso/LoginPage';

/** Una schermata si è rotta: al posto della pagina bianca, che cosa fare. Non si invia niente. */
export function CrashPage() {
  return (
    <AccessFrame title="Qualcosa non ha funzionato">
      <p className="access__hint" role="alert">
        Ricarica la pagina. Quello che avevi già salvato non si perde.
      </p>
      <button type="button" className="access__primary" onClick={() => window.location.reload()}>
        Ricarica
      </button>
      <button
        type="button"
        className="access__secondary"
        onClick={() => window.location.assign(import.meta.env.BASE_URL)}
      >
        Torna alla Home
      </button>
    </AccessFrame>
  );
}
