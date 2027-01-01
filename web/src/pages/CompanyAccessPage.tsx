import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { allows, describeError, type Me } from '../api/client';
import { formatDateTime } from '../api/organization';
import {
  ACCESS_REFRESH_MS,
  ACCESS_STATUS_LABELS,
  hoursText,
  partsText,
  readingText,
  staffLabel,
  type AccessReading,
  type CompanyAccesses,
  type PlatformAccess,
} from '../api/platform-access';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

const keyOf = (orgId: string) => ['sinfonia-access', orgId];

function useCompanyAccesses(me: Me) {
  const { api } = useSession();
  return useQuery({
    queryKey: keyOf(me.current.orgId),
    queryFn: () => api<CompanyAccesses>('/sinfonia-access'),
    enabled: me.current.role === 'ADMIN' && allows(me, 'organization.manage'),
    refetchInterval: ACCESS_REFRESH_MS,
    retry: false,
  });
}

function useCloseAccess(orgId: string) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/sinfonia-access/${id}/close`, { method: 'POST', body: {} }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keyOf(orgId) }),
  });
}

/** A3-4: always on the screen of an administrator while SinfonIA reads, or asks to. */
export function CompanyAccessNotice({ me }: { me: Me }) {
  const query = useCompanyAccesses(me);
  const close = useCloseAccess(me.current.orgId);
  const items = query.data?.items ?? [];
  const open = items.filter((a) => a.status === 'ACTIVE');
  const pending = items.filter((a) => a.status === 'PENDING');
  if (open.length === 0 && pending.length === 0) return null;
  return (
    <section className="access-notice" aria-label="Accesso di SinfonIA">
      {open.map((a) => (
        <p key={a.id}>
          <span>
            <strong>{a.requester.email}</strong> ({staffLabel(a.requester.staff)}) può consultare i
            dati dell’azienda in sola lettura fino al {formatDateTime(a.validUntil!)}.
          </span>{' '}
          <button
            type="button"
            className="link"
            disabled={close.isPending}
            onClick={() => close.mutate(a.id)}
          >
            Chiudi l’accesso
          </button>{' '}
          <Link to="/accesso-sinfonia">Che cosa ha letto</Link>
        </p>
      ))}
      {pending.length > 0 && (
        <p>
          SinfonIA chiede di consultare i dati dell’azienda.{' '}
          <Link to="/accesso-sinfonia">Vedi la richiesta</Link>
        </p>
      )}
      {close.isError && (
        <p className="error" role="alert">
          {describeError(close.error)}
        </p>
      )}
    </section>
  );
}

export function CompanyAccessPage({ me }: { me: Me }) {
  const query = useCompanyAccesses(me);
  const close = useCloseAccess(me.current.orgId);
  const items = query.data?.items ?? [];
  const pending = items.filter((a) => a.status === 'PENDING');
  const others = items.filter((a) => a.status !== 'PENDING');
  return (
    <>
      <h1>Accesso di SinfonIA</h1>
      <p className="muted">
        Chi lavora su SinfonIA non vede i dati dell’azienda. Se serve per aiutarti, lo chiede qui:
        decidi tu che cosa può vedere e per quanto. Può solo leggere, mai cambiare, aprire file o
        esportare. Lo chiudi quando vuoi, e trovi qui tutto quello che è stato letto.
      </p>
      {query.isPending && <p className="muted">Caricamento…</p>}
      {(query.error ?? close.error) && (
        <p className="error" role="alert">
          {describeError(query.error ?? close.error)}
        </p>
      )}
      {query.data && items.length === 0 && <p>Nessuna richiesta finora.</p>}
      {pending.map((a) => (
        <AnswerCard
          key={a.id}
          access={a}
          orgId={me.current.orgId}
          mayAnswer={query.data?.mayAnswer === true}
          email={me.email}
        />
      ))}
      {others.map((a) => (
        <section
          key={a.id}
          className="card"
          aria-label={`Accesso del ${formatDateTime(a.createdAt)}`}
        >
          <AccessFacts access={a} />
          {a.status === 'ACTIVE' && (
            <button
              type="button"
              className="danger"
              disabled={close.isPending}
              onClick={() => close.mutate(a.id)}
            >
              Chiudi l’accesso
            </button>
          )}
          {a.decidedBy && a.status !== 'REFUSED' && (
            <Readings id={a.id} open={a.status === 'ACTIVE'} />
          )}
        </section>
      ))}
    </>
  );
}

export function AccessFacts({ access: a }: { access: PlatformAccess }) {
  return (
    <dl className="facts">
      <dt>Chiesto da</dt>
      <dd>
        {a.requester.email} ({staffLabel(a.requester.staff)}), il {formatDateTime(a.createdAt)}
      </dd>
      <dt>Motivo</dt>
      <dd>{a.reason}</dd>
      <dt>Stato</dt>
      <dd>{ACCESS_STATUS_LABELS[a.status]}</dd>
      <dt>Parti</dt>
      <dd>{partsText(a.grantedParts.length > 0 ? a.grantedParts : a.requestedParts)}</dd>
      {a.decidedBy && a.decidedAt && (
        <>
          <dt>Risposta</dt>
          <dd>
            {a.decidedBy}, il {formatDateTime(a.decidedAt)}
          </dd>
        </>
      )}
      {a.validUntil && (
        <>
          <dt>Fine</dt>
          <dd>
            {a.closedAt
              ? `chiuso il ${formatDateTime(a.closedAt)}${a.closedBy ? ` da ${a.closedBy}` : ''}`
              : formatDateTime(a.validUntil)}
          </dd>
        </>
      )}
    </dl>
  );
}

function AnswerCard({
  access: a,
  orgId,
  mayAnswer,
  email,
}: {
  access: PlatformAccess;
  orgId: string;
  mayAnswer: boolean;
  email: string | null;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [parts, setParts] = useState(() => a.requestedParts.map((p) => p.id));
  const [hours, setHours] = useState(a.requestedHours);
  const answer = useMutation({
    mutationFn: (accept: boolean) =>
      api(`/sinfonia-access/${a.id}/${accept ? 'accept' : 'refuse'}`, {
        method: 'POST',
        body: accept ? { parts, hours } : {},
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keyOf(orgId) }),
  });
  const own = email !== null && email === a.requester.email;
  return (
    <section className="card form" aria-label="Richiesta di accesso">
      <h2>{a.requester.email} chiede di consultare l’azienda</h2>
      <p className="muted">{staffLabel(a.requester.staff)}</p>
      <p>Motivo: {a.reason}</p>
      <p className="muted">
        Senza una risposta entro il {formatDateTime(a.answerBy)} la richiesta decade.
      </p>
      {own || !mayAnswer ? (
        <>
          <p>
            Parti: {partsText(a.requestedParts)}. Durata: {hoursText(a.requestedHours)}.
          </p>
          <p className="notice">
            {own
              ? 'È la tua richiesta: risponde un altro amministratore.'
              : 'Risponde un amministratore che può dare deleghe.'}
          </p>
        </>
      ) : (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            answer.mutate(true);
          }}
        >
          <fieldset className="plain-fieldset">
            <legend>Che cosa può vedere</legend>
            {a.requestedParts.map((p) => (
              <label key={p.id} className="check">
                <input
                  type="checkbox"
                  checked={parts.includes(p.id)}
                  onChange={(e) =>
                    setParts((v) =>
                      e.target.checked ? [...v, p.id] : v.filter((id) => id !== p.id),
                    )
                  }
                />
                {p.label}
              </label>
            ))}
          </fieldset>
          <p className="muted">
            I nomi scritti dentro un dato, per esempio chi ha fatto una rilevazione, restano
            visibili. File, note interne e commenti no.
          </p>
          <label htmlFor={`hours-${a.id}`}>Per quanto</label>
          <select
            id={`hours-${a.id}`}
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {Array.from({ length: a.requestedHours }, (_, i) => i + 1).map((h) => (
              <option key={h} value={h}>
                {hoursText(h)}
              </option>
            ))}
          </select>
          <span className="actions">
            <button type="submit" disabled={parts.length === 0 || answer.isPending}>
              Accetta
            </button>
            <button
              type="button"
              className="secondary"
              disabled={answer.isPending}
              onClick={() => answer.mutate(false)}
            >
              Rifiuta
            </button>
          </span>
          {answer.isError && (
            <p className="error" role="alert">
              {describeError(answer.error)}
            </p>
          )}
        </form>
      )}
    </section>
  );
}

function Readings({ id, open }: { id: string; open: boolean }) {
  const { api } = useSession();
  const [shown, setShown] = useState(false);
  const query = useQuery({
    queryKey: ['sinfonia-access-readings', id],
    queryFn: () => api<AccessReading[]>(`/sinfonia-access/${id}/readings`),
    enabled: shown,
    ...(open ? { refetchInterval: ACCESS_REFRESH_MS } : {}),
  });
  if (!shown) {
    return (
      <p>
        <button type="button" className="link" onClick={() => setShown(true)}>
          Mostra che cosa è stato letto
        </button>
      </p>
    );
  }
  return (
    <>
      <h3>Che cosa è stato letto</h3>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.data?.length === 0 && <p className="muted">Nulla.</p>}
      <ul className="plain">
        {(query.data ?? []).map((r, i) => (
          <li key={`${r.at}-${i}`}>
            {readingText(r)} <span className="muted">{formatDateTime(r.at)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
