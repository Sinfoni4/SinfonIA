import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

import { romeDay, type ReceivedGrant } from '../api/delegations';
import { dayLabel, numberLabel, quarterLabel, shiftQuarter, type RefundView } from '../api/excise';
import { useSession } from '../session/session';

/** The quarter of today in Rome, e.g. «2026-Q4». */
export function quarterOfToday(now = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(now);
  return `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;
}

/**
 * «Rimborso accise gasolio» of an association: the companies that delegated the refund to it, with
 * how their quarter stands, each opening on the company's own page through the delegation. An
 * association has no vehicles of its own: it works on the data of its companies.
 */
export function ExciseCompanies() {
  const { api } = useSession();
  const [quarter, setQuarter] = useState(quarterOfToday);
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const delegated = (grants.data ?? []).filter((g) => g.excise && g.usable);
  return (
    <>
      <h1>Rimborso accise gasolio</h1>
      <p className="muted">
        Le imprese che hanno delegato il rimborso accise all’associazione. Si lavora sui loro dati:
        mezzi, km, fatture e dichiarazione si aprono dalla riga di ciascuna.
      </p>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          onClick={() => setQuarter(shiftQuarter(quarter, -1))}
        >
          ← Trimestre prima
        </button>
        <strong>{quarterLabel(quarter)}</strong>
        <button
          type="button"
          className="secondary"
          onClick={() => setQuarter(shiftQuarter(quarter, 1))}
        >
          Trimestre dopo →
        </button>
      </div>
      {grants.isError && (
        <p className="error" role="alert">
          Non riesco a leggere le deleghe ricevute.
        </p>
      )}
      {!grants.data && !grants.isError && <p className="muted">Carico le deleghe…</p>}
      {grants.data && delegated.length === 0 && (
        <p className="muted">
          Nessuna impresa ha ancora delegato il rimborso accise: la delega la dà l’impresa dalla sua
          pagina «Deleghe».
        </p>
      )}
      {delegated.length > 0 && (
        <table className="list cards" aria-label="Imprese con la delega sul rimborso accise">
          <thead>
            <tr>
              <th>Impresa</th>
              <th>Delega fino al</th>
              <th>Fatture da rivedere</th>
              <th>Anomalie da sistemare</th>
              <th>Rimborso</th>
              <th>Dichiarazione</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {delegated.map((g) => (
              <CompanyRow key={g.id} grant={g} quarter={quarter} />
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function CompanyRow({ grant, quarter }: { grant: ReceivedGrant; quarter: string }) {
  const { api } = useSession();
  const refund = useQuery({
    queryKey: ['excise', `/grants/${grant.id}/excise`, 'refund', quarter],
    queryFn: () => api<RefundView>(`/grants/${grant.id}/excise/refund?quarter=${quarter}`),
    retry: false,
  });
  const view = refund.data;
  const declaration = view?.current
    ? view.current.sent
      ? `Versione ${view.current.version} inviata il ${dayLabel(view.current.sent.date)}`
      : `Versione ${view.current.version} approvata, da inviare`
    : 'Non ancora approvata';
  const missing = refund.isError ? 'non disponibile' : '…';
  return (
    <tr>
      <td data-label="Impresa">{grant.grantor.name}</td>
      <td data-label="Delega fino al">{dayLabel(romeDay(grant.validUntil))}</td>
      <td data-label="Fatture da rivedere">{view ? view.toReview : missing}</td>
      <td data-label="Anomalie da sistemare">{view ? view.blocking : missing}</td>
      <td data-label="Rimborso">
        {view
          ? view.rateTable
            ? `${numberLabel(view.totals.refund)} €`
            : 'Tabella aliquote non pubblicata'
          : missing}
      </td>
      <td data-label="Dichiarazione">{view ? declaration : missing}</td>
      <td>
        <Link to={`/deleghe/${grant.id}/rimborso-accise`} className="button secondary">
          Apri
        </Link>
      </td>
    </tr>
  );
}
