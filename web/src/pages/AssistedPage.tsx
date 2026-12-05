import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';

import { describeError } from '../api/client';
import { type AssistedCompany } from '../api/delegations';
import { hectares } from '../api/land';
import { formatDate } from '../api/practices';
import { useSession } from '../session/session';

/**
 * Fase 6A-1: the companies a CAA assists through their delegations, for the person signed in:
 * what each delegation covers, until when, and the CAP campaign of the year with what still blocks
 * «pronta». Every campaign opens through the delegation, with its own checks.
 */

function covers(c: AssistedCompany): string {
  const parts = [
    ...(c.pac ? ['campagne PAC'] : []),
    ...(c.documents ? ['documenti'] : []),
    ...(c.land ? ['terreni'] : []),
    ...(c.profile ? ['profilo aziendale'] : []),
    ...c.registers.map((r) => r.label),
    'pratiche',
  ];
  return parts.join(', ');
}

function expiry(c: AssistedCompany): string {
  const date = formatDate(c.validUntil);
  if (c.daysLeft <= 1) return `scade il ${date}, domani o prima`;
  return c.daysLeft <= 30 ? `scade il ${date}, tra ${c.daysLeft} giorni` : `fino al ${date}`;
}

function Campaign({ company }: { company: AssistedCompany }) {
  if (!company.pac) {
    return <p className="muted">La delega non comprende le campagne PAC.</p>;
  }
  if (company.pacOff) {
    return <p className="muted">L’azienda non ha attivato le campagne PAC.</p>;
  }
  const c = company.campaign;
  if (!c) {
    return (
      <p>
        Nessuna campagna PAC ancora.{' '}
        <Link to={`/deleghe/${company.grantId}/campagne-pac`}>Apri le campagne</Link>
      </p>
    );
  }
  return (
    <p>
      Campagna {c.year}: <strong>{c.stateLabel}</strong> · {c.interventions}{' '}
      {c.interventions === 1 ? 'intervento' : 'interventi'} · {hectares(c.area)}
      {' · '}
      {c.blockers === 0
        ? 'nulla blocca «pronta»'
        : c.blockers === 1
          ? '1 adempimento blocca «pronta»'
          : `${c.blockers} adempimenti bloccano «pronta»`}
      <br />
      <Link to={`/deleghe/${company.grantId}/campagne-pac?campagna=${c.id}&da=assistite`}>
        Apri la campagna {c.year}
      </Link>
    </p>
  );
}

export function AssistedPage() {
  const { api } = useSession();
  const list = useQuery({
    queryKey: ['grants', 'assisted'],
    queryFn: () => api<AssistedCompany[]>('/grants/assisted'),
  });
  const rows = list.data ?? [];
  return (
    <>
      <h1>Aziende assistite</h1>
      <p className="muted">
        Le aziende che hanno delegato la tua organizzazione e che tu puoi seguire: che cosa
        comprende la delega, fino a quando, e la campagna PAC dell’anno. Ogni apertura resta
        nell’attività dell’azienda. Per una delega che non vedi qui, l’amministratore deve proporti
        come persona della delega e l’azienda deve approvarti.
      </p>
      {list.isError && (
        <p className="error" role="alert">
          {describeError(list.error)}
        </p>
      )}
      {list.isSuccess && rows.length === 0 && (
        <p className="muted">Nessuna azienda da seguire, per ora.</p>
      )}
      {rows.length > 0 && (
        <ul className="plain" aria-label="Aziende assistite">
          {rows.map((c) => (
            <li key={c.grantId} className="card">
              <h2>{c.name}</h2>
              <p className="muted">
                Delega: {covers(c)} · {expiry(c)}
              </p>
              <Campaign company={c} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
