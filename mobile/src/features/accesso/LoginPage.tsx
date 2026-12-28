import { useState, type FormEvent, type ReactNode } from 'react';

import { ApiError, describeError } from '@/api/http';
import { useOnline } from '@/app/avvisi/online';
import { DiamondField } from '@/design-system/DiamondField';
import { SinfoniaLogo } from '@/design-system/SinfoniaLogo';
import { useSession, type LoginStarted } from '@/session/session';

import './accesso.css';

/** La cornice delle pagine prima dell'accesso: marchio e una sola cosa da fare. */
export function AccessFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="access">
      <DiamondField />
      <div className="access__body">
        <div className="access__brand">
          <SinfoniaLogo size={64} />
          <span>SinfonIA</span>
        </div>
        <h1 className="access__title">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** Email e codice, come nella dashboard. */
export function LoginPage({ notice }: { notice?: string }) {
  const { startLogin, verifyLogin } = useSession();
  const online = useOnline();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [started, setStarted] = useState<LoginStarted | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (event: FormEvent, action: () => Promise<void>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err: unknown) {
      setError(
        err instanceof ApiError && err.status === 401
          ? 'Codice non valido o scaduto.'
          : describeError(err),
      );
    } finally {
      setBusy(false);
    }
  };

  const sendCode = (event: FormEvent) =>
    run(event, async () => {
      const answer = await startLogin(email.trim());
      setStarted(answer);
      setCode(answer.demoCode ?? '');
    });

  const checkCode = (event: FormEvent) =>
    run(event, async () => {
      await verifyLogin(started?.challengeId ?? '', code);
      // Se si resta qui (nessuna azienda), il codice è già usato: si riparte dall'email.
      setStarted(null);
    });

  return (
    <AccessFrame title="Accedi">
      {!online && (
        <p className="access__notice" role="alert">
          Manca la connessione: per accedere serve la rete. Appena torna puoi continuare da qui.
        </p>
      )}
      {notice && !started && (
        <p className="access__notice" role="status">
          {notice}
        </p>
      )}
      {!started ? (
        <form className="access__form" onSubmit={(e) => void sendCode(e)} noValidate>
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoCapitalize="none"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button type="submit" className="access__primary" disabled={busy || !email.includes('@')}>
            Ricevi il codice
          </button>
        </form>
      ) : (
        <form className="access__form" onSubmit={(e) => void checkCode(e)} noValidate>
          <p className="access__hint">
            {started.demoCode
              ? 'Utenza demo: nessuna email, il codice è già inserito qui sotto. Vale 10 minuti.'
              : `Se l'indirizzo ${email.trim()} è registrato, ti abbiamo inviato un codice di 6 cifre. Vale 10 minuti.`}
          </p>
          {started.devCode && (
            <p className="access__hint" role="note">
              Ambiente di sviluppo: il codice è <strong>{started.devCode}</strong>
            </p>
          )}
          <label htmlFor="code">Codice</label>
          <input
            id="code"
            className="access__code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button type="submit" className="access__primary" disabled={busy || code.length !== 6}>
            Entra
          </button>
          <button
            type="button"
            className="access__secondary"
            disabled={busy}
            onClick={() => {
              setStarted(null);
              setError(null);
            }}
          >
            Usa un&apos;altra email
          </button>
        </form>
      )}
      {error && (
        <p className="access__error" role="alert">
          {error}
        </p>
      )}
    </AccessFrame>
  );
}
