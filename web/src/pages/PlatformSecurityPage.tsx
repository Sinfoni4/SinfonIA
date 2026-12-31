import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { describeError } from '../api/client';
import { useSession } from '../session/session';

import { ConfirmationCode, useConfirmationCode } from './platform-confirmation';
import { RecoveryCodes } from './PlatformFactorPage';

import type { Verification } from '../api/platform';

import { useMutation } from '@/hooks/use-mutation';

/** A3-2: one's own authenticator app: new recovery codes, or another phone. */
export function PlatformSecurityPage() {
  const { api, enterPlatform } = useSession();
  const queryClient = useQueryClient();
  const confirm = useConfirmationCode();
  const [codes, setCodes] = useState<string[] | null>(null);
  const query = useQuery({
    queryKey: ['platform', 'factor'],
    queryFn: () =>
      api<{ activeSince: string | null; recoveryCodesLeft: number }>('/platform/factor'),
  });
  const renew = useMutation({
    mutationFn: (verification: Verification) =>
      api<{ recoveryCodes: string[] }>('/platform/factor/recovery-codes', {
        method: 'POST',
        body: { verification },
      }),
    onSuccess: async (data) => {
      setCodes(data.recoveryCodes);
      await queryClient.invalidateQueries({ queryKey: ['platform', 'factor'] });
    },
    onSettled: () => confirm.reset(),
  });
  const change = useMutation({
    mutationFn: (verification: Verification) =>
      api('/platform/factor/reset', { method: 'POST', body: { verification } }),
    // The console is closed now: the next step is the QR for the new phone.
    onSuccess: () => enterPlatform(),
    onSettled: () => confirm.reset(),
  });
  const error = query.error ?? renew.error ?? change.error;
  const busy = renew.isPending || change.isPending;

  return (
    <>
      <h1>Sicurezza</h1>
      <p className="muted">
        La tua app di autenticazione: serve per entrare nella console e per confermare le azioni
        importanti.
      </p>
      {query.data && (
        <p>
          {query.data.activeSince &&
            `Attiva dal ${new Date(query.data.activeSince).toLocaleDateString('it-IT')}. `}
          Codici di recupero ancora validi: <strong>{query.data.recoveryCodesLeft}</strong> su 10.
        </p>
      )}
      {codes && (
        <section className="card form" aria-labelledby="new-codes-title">
          <h2 id="new-codes-title">I nuovi codici di recupero</h2>
          <RecoveryCodes codes={codes} />
        </section>
      )}
      <section className="card form" aria-labelledby="factor-change-title">
        <h2 id="factor-change-title">Cambia</h2>
        <p className="muted">
          I nuovi codici di recupero annullano quelli di prima. Se cambi telefono, la console si
          chiude su tutti i dispositivi e attivi l’app su quello nuovo.
        </p>
        <ConfirmationCode confirm={confirm} idPrefix="security" />
        <button
          type="button"
          disabled={!confirm.verification || busy}
          onClick={() => confirm.verification && renew.mutate(confirm.verification)}
        >
          Genera nuovi codici di recupero
        </button>
        <button
          type="button"
          className="secondary"
          disabled={!confirm.verification || busy}
          onClick={() => confirm.verification && change.mutate(confirm.verification)}
        >
          Cambia telefono
        </button>
        {error && (
          <p className="error" role="alert">
            {describeError(error)}
          </p>
        )}
      </section>
    </>
  );
}
