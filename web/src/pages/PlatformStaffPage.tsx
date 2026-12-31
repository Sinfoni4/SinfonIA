import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';

import { describeError } from '../api/client';
import { useSession } from '../session/session';

import { ConfirmationCode, useConfirmationCode } from './platform-confirmation';

import type { PlatformStaff, PlatformStaffMember, Verification } from '../api/platform';

import { useMutation } from '@/hooks/use-mutation';

/**
 * A3-1: who works in the console, only for the owner («Titolare»). The technicians are named and
 * removed here, with a confirmation code; the owner changes only from the server.
 */
export function PlatformStaffPage() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const confirm = useConfirmationCode();
  const [email, setEmail] = useState('');
  const [leaving, setLeaving] = useState<PlatformStaffMember | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['platform', 'staff'],
    queryFn: () => api<PlatformStaff>('/platform/staff'),
  });

  const settled = async (message: string) => {
    setDone(message);
    setEmail('');
    setLeaving(null);
    confirm.reset();
    await queryClient.invalidateQueries({ queryKey: ['platform'] });
  };
  const appoint = useMutation({
    mutationFn: (verification: Verification) =>
      api<{ email: string; noticeSent: boolean }>('/platform/staff', {
        method: 'POST',
        body: { email: email.trim(), verification },
      }),
    onSuccess: (data) =>
      settled(
        data.noticeSent
          ? `${data.email} è ora un Tecnico. Gli abbiamo scritto come entrare.`
          : `${data.email} è ora un Tecnico, ma l’email di avviso non è partita: avvisalo tu.`,
      ),
    // A used or wrong code cannot be retried: a new one is needed.
    onError: () => confirm.reset(),
  });
  const revoke = useMutation({
    mutationFn: (input: { userId: string; verification: Verification }) =>
      api<{ email: string }>(`/platform/staff/${input.userId}/revoke`, {
        method: 'POST',
        body: { verification: input.verification },
      }),
    onSuccess: (data) =>
      settled(`${data.email} non è più un Tecnico. Le sue sessioni sono state chiuse.`),
    onError: () => confirm.reset(),
  });

  const data = query.data;
  const technicians = data?.people.filter((p) => p.staff === 'TECHNICIAN') ?? [];
  const full = data !== undefined && technicians.length >= data.maxTechnicians;
  const pending = appoint.isPending || revoke.isPending;
  const error = appoint.error ?? revoke.error;

  const start = (person: PlatformStaffMember | null) => {
    setLeaving(person);
    setDone(null);
    appoint.reset();
    revoke.reset();
    confirm.reset();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!confirm.verification || pending) return;
    setDone(null);
    if (leaving) {
      revoke.mutate({ userId: leaving.userId, verification: confirm.verification });
    } else {
      appoint.mutate(confirm.verification);
    }
  };

  return (
    <>
      <h1>Titolare e Tecnici</h1>
      <p className="muted">
        Il Tecnico crea, configura e assiste le organizzazioni. Non vede i costi, legge nel registro
        solo le proprie azioni e non può nominare altri Tecnici.
      </p>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {data && (
        <table className="list cards">
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Ruolo</th>
              <th scope="col">Stato</th>
              <th scope="col">Azioni</th>
            </tr>
          </thead>
          <tbody>
            {data.people.map((p) => (
              <tr key={p.userId}>
                <td data-label="Email">{p.email}</td>
                <td data-label="Ruolo">{p.staff === 'OWNER' ? 'Titolare' : 'Tecnico'}</td>
                <td data-label="Stato">
                  {p.staff === 'TECHNICIAN' && p.inOrganization
                    ? 'Console chiusa: fa parte di un’azienda'
                    : p.entered
                      ? 'Attivo'
                      : 'Non è ancora entrato'}
                </td>
                <td data-label="Azioni">
                  {p.staff === 'TECHNICIAN' ? (
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`Togli il ruolo a ${p.email}`}
                      disabled={pending}
                      onClick={() => start(p)}
                    >
                      Togli il ruolo
                    </button>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {done && (
        <p className="notice" role="status">
          {done}
        </p>
      )}
      {data && (leaving || !full) && (
        <form className="card form" onSubmit={submit} aria-labelledby="staff-form-title">
          <h2 id="staff-form-title">{leaving ? 'Togli il ruolo di Tecnico' : 'Nuovo Tecnico'}</h2>
          {leaving ? (
            <p>
              <strong>{leaving.email}</strong> esce subito dalla console, su tutti i dispositivi.
            </p>
          ) : (
            <>
              <label htmlFor="staff-email">Email del Tecnico</label>
              <input
                id="staff-email"
                type="email"
                autoComplete="off"
                maxLength={254}
                value={email}
                aria-describedby="staff-email-help"
                onChange={(e) => setEmail(e.target.value)}
              />
              <p className="muted" id="staff-email-help">
                Serve un indirizzo dedicato, che non fa parte di nessuna azienda su SinfonIA.
              </p>
            </>
          )}
          <ConfirmationCode confirm={confirm} idPrefix="staff" />
          <button
            type="submit"
            disabled={!confirm.verification || pending || (!leaving && !email.includes('@'))}
          >
            {leaving ? 'Togli il ruolo' : 'Nomina Tecnico'}
          </button>
          {leaving && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => start(null)}
            >
              Annulla
            </button>
          )}
          {error && (
            <p className="error" role="alert">
              {describeError(error)}
            </p>
          )}
        </form>
      )}
      {full && !leaving && (
        <p className="muted">
          I Tecnici sono già {data.maxTechnicians}, il massimo. Per nominarne un altro togli prima
          il ruolo a uno di loro.
        </p>
      )}
      <p className="muted">Il Titolare si cambia solo dal server.</p>
    </>
  );
}
