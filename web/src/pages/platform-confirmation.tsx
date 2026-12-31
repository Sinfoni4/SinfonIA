import { useState } from 'react';

import { describeError } from '../api/client';
import { useSession } from '../session/session';

import type { Verification } from '../api/platform';

import { useMutation } from '@/hooks/use-mutation';

/** G2: the fresh code that confirms a critical action of the console, sent with the action. */
export function useConfirmationCode() {
  const { api } = useSession();
  const [challenge, setChallenge] = useState<{ challengeId: string; devCode?: string } | null>(
    null,
  );
  const [code, setCode] = useState('');
  const request = useMutation({
    mutationFn: () =>
      api<{ challengeId: string; devCode?: string }>('/platform/verification', {
        method: 'POST',
        body: {},
      }),
    onSuccess: (data) => {
      setChallenge(data);
      setCode('');
    },
  });
  const verification: Verification | null =
    challenge && /^\d{6}$/.test(code) ? { challengeId: challenge.challengeId, code } : null;
  const reset = () => {
    setChallenge(null);
    setCode('');
  };
  return { request, challenge, code, setCode, verification, reset };
}

export function ConfirmationCode({
  confirm,
  idPrefix,
}: {
  confirm: ReturnType<typeof useConfirmationCode>;
  idPrefix: string;
}) {
  if (!confirm.challenge) {
    return (
      <>
        <button
          type="button"
          className="secondary"
          disabled={confirm.request.isPending}
          onClick={() => confirm.request.mutate()}
        >
          Invia il codice di conferma alla mia email
        </button>
        {confirm.request.isError && (
          <p className="error" role="alert">
            {describeError(confirm.request.error)}
          </p>
        )}
      </>
    );
  }
  return (
    <>
      <p className="muted">Ti abbiamo inviato un codice di 6 cifre. Vale 10 minuti.</p>
      {confirm.challenge.devCode && (
        <p className="dev-code" role="note">
          Ambiente di sviluppo: il codice è <strong>{confirm.challenge.devCode}</strong>
        </p>
      )}
      <label htmlFor={`${idPrefix}-code`}>Codice di conferma</label>
      <input
        id={`${idPrefix}-code`}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={confirm.code}
        onChange={(e) => confirm.setCode(e.target.value.replace(/\D/g, ''))}
      />
    </>
  );
}
