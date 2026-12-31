import { useState } from 'react';

import type { Verification } from '../api/platform';

/**
 * A3-2: a new code of the authenticator app, or a recovery code: to enter the console and to
 * confirm a critical action, sent with the action itself.
 */
export function useConfirmationCode() {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const written = code.trim();
  const complete = recovery
    ? /^[a-z2-7]{12}$/i.test(written.replace(/[\s-]/g, ''))
    : /^\d{6}$/.test(written);
  const verification: Verification | null = complete ? { code: written } : null;
  const reset = () => setCode('');
  const switchKind = () => {
    setRecovery((r) => !r);
    setCode('');
  };
  return { code, setCode, recovery, switchKind, verification, reset };
}

export function ConfirmationCode({
  confirm,
  idPrefix,
  label = 'Codice di conferma',
}: {
  confirm: ReturnType<typeof useConfirmationCode>;
  idPrefix: string;
  label?: string;
}) {
  const { recovery } = confirm;
  return (
    <>
      <label htmlFor={`${idPrefix}-code`}>{recovery ? 'Codice di recupero' : label}</label>
      <input
        id={`${idPrefix}-code`}
        inputMode={recovery ? 'text' : 'numeric'}
        autoComplete={recovery ? 'off' : 'one-time-code'}
        maxLength={recovery ? 20 : 6}
        value={confirm.code}
        aria-describedby={`${idPrefix}-code-help`}
        onChange={(e) =>
          confirm.setCode(recovery ? e.target.value : e.target.value.replace(/\D/g, ''))
        }
      />
      <p className="muted" id={`${idPrefix}-code-help`}>
        {recovery
          ? 'Uno dei dieci codici salvati quando hai attivato l’app. Vale una volta sola.'
          : 'Le 6 cifre dell’app di autenticazione sul tuo telefono. Ogni codice vale una volta sola: per un’altra azione aspetta il successivo.'}
      </p>
      <button type="button" className="link" onClick={confirm.switchKind}>
        {recovery ? 'Usa il codice dell’app' : 'Non ho il telefono: uso un codice di recupero'}
      </button>
    </>
  );
}
