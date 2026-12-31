import { useEffect, useRef, useState, type FormEvent } from 'react';

import { describeError } from '../api/client';
import { useSession } from '../session/session';

import { ConfirmationCode, useConfirmationCode } from './platform-confirmation';
import { QrCode } from './UploadLinks';

/** The ten recovery codes: seen once, copied or printed by the person. */
export function RecoveryCodes({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <>
      <p>
        Servono per entrare se perdi il telefono. Ognuno vale una volta sola.{' '}
        <strong>Non li vedrai più:</strong> scrivili o stampali e tienili in un posto sicuro, non
        sul telefono.
      </p>
      <ol aria-label="Codici di recupero" className="grid grid-cols-2 gap-2 pl-8 font-mono">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <button type="button" className="secondary" onClick={() => void copy()}>
        Copia i codici
      </button>
      {copied !== null && (
        <p role="status">{copied ? 'Codici copiati.' : 'Copia non riuscita: scrivili a mano.'}</p>
      )}
    </>
  );
}

/**
 * A3-2: the step between the login and the console. The first time the authenticator app is set
 * up; then its code opens the console for eight hours.
 */
export function PlatformFactorPage({ setup, back }: { setup: boolean; back?: () => void }) {
  const { logout } = useSession();
  const [error, setError] = useState<string | null>(null);
  return (
    <main className="auth">
      <section className="card auth-card" aria-labelledby="factor-title">
        {setup ? <SetUp /> : <Enter />}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {back && (
          <button type="button" className="link" onClick={back}>
            Torna indietro
          </button>
        )}
        <button
          type="button"
          className="link"
          onClick={() => void logout().catch((err: unknown) => setError(describeError(err)))}
        >
          Esci
        </button>
      </section>
    </main>
  );
}

function Enter() {
  const { passFactor } = useSession();
  const confirm = useConfirmationCode();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!confirm.verification || busy) return;
    setBusy(true);
    setError(null);
    try {
      await passFactor(confirm.verification.code);
    } catch (err: unknown) {
      setError(describeError(err));
      confirm.reset();
      setBusy(false);
    }
  };
  return (
    <>
      <h1 id="factor-title">Entra nella console</h1>
      <p className="muted">Dopo il codice la console resta aperta per 8 ore.</p>
      <form onSubmit={(e) => void submit(e)} noValidate>
        <ConfirmationCode confirm={confirm} idPrefix="factor" label="Codice dell’app" />
        <button type="submit" disabled={busy || !confirm.verification}>
          Entra
        </button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
      <p className="muted">
        Senza telefono e senza codici di recupero: il Titolare azzera l’app di un Tecnico; quella
        del Titolare si azzera solo dal server.
      </p>
    </>
  );
}

function SetUp() {
  const { setupFactor, activateFactor, enterPlatform } = useSession();
  const [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = async () => {
    setError(null);
    try {
      setSecret(await setupFactor());
    } catch (err: unknown) {
      setError(describeError(err));
    }
  };
  // Once per page, also under React's development double effects: a second QR cancels the first.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void ask();
  });

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err: unknown) {
      setError(describeError(err));
      setCode('');
    }
    setBusy(false);
  };
  const activate = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => setCodes(await activateFactor(code)));
  };
  const failure = error && (
    <p className="error" role="alert">
      {error}
    </p>
  );

  if (codes) {
    return (
      <>
        <h1 id="factor-title">Salva i codici di recupero</h1>
        <RecoveryCodes codes={codes} />
        <button type="button" disabled={busy} onClick={() => void run(enterPlatform)}>
          Li ho salvati, entra nella console
        </button>
        {failure}
      </>
    );
  }
  return (
    <>
      <h1 id="factor-title">Attiva l’app di autenticazione</h1>
      <p>
        Per la console, oltre all’email, serve il codice di un’app sul telefono: Google
        Authenticator, Microsoft Authenticator o un’altra dello stesso tipo.
      </p>
      {!secret && !error && <p className="muted">Caricamento…</p>}
      {!secret && error && (
        <>
          {failure}
          <button type="button" onClick={() => void ask()}>
            Riprova
          </button>
        </>
      )}
      {secret && (
        <form onSubmit={activate} noValidate>
          <p>1. Nell’app aggiungi un account e inquadra questo codice.</p>
          <QrCode value={secret.uri} size={200} label="QR per l’app di autenticazione" />
          <details>
            <summary>Non riesci a inquadrarlo?</summary>
            <p className="muted">Scrivi questa chiave nell’app, tipo «basata sul tempo»:</p>
            <p>
              <code className="break-all">{secret.secret.match(/.{1,4}/g)?.join(' ')}</code>
            </p>
          </details>
          <label htmlFor="factor-first">2. Scrivi le 6 cifre che mostra l’app</label>
          <input
            id="factor-first"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
          <button type="submit" disabled={busy || code.length !== 6}>
            Attiva
          </button>
          {failure}
        </form>
      )}
    </>
  );
}
