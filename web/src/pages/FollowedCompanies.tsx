import { useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';

import { describeError, type Me } from '../api/client';
import { delegatedPath, seesCollected, type FollowedCompany } from '../api/collected';
import { formatDateTime, NETWORK_TYPES } from '../api/organization';
import { formatDate } from '../api/practices';
import { useSession } from '../session/session';

import { Button } from '@/components/ui/button';

/** Shown at first: with many companies «Arrivati» must stay within reach. */
const FIRST = 9;

/**
 * M10e-2 (docs/mobile/PIANO_M10E.md): the companies followed through a delegation, inside «Dati
 * raccolti». For each one what is missing and when something last arrived, only in what its
 * delegations cover; the entries open through the delegation. A company that gave none is not
 * here, not even by name.
 */
export function FollowedCompanies({ me }: { me: Me }) {
  const { api } = useSession();
  const [all, setAll] = useState(false);
  const query = useQuery({
    queryKey: ['collected', me.current.orgId, 'followed'],
    queryFn: () => api<FollowedCompany[]>('/dashboard/followed'),
    staleTime: 0,
  });
  const type = me.organizations.find((o) => o.orgId === me.current.orgId)?.type;
  const isCaa = type === 'CAA';
  // Who usually follows companies is told there are none; the others are not bothered with it.
  const expected =
    isCaa || (type !== undefined && NETWORK_TYPES.includes(type)) || !seesCollected(me);
  const companies = query.data ?? [];
  if (!query.isError && companies.length === 0 && !expected) return null;
  const waiting = companies.filter((c) => c.total > 0 || incomplete(c));
  const quiet = companies.filter((c) => !waiting.includes(c));
  return (
    <section aria-labelledby="followed-title">
      <h2 id="followed-title">
        Aziende che seguo{companies.length > 0 ? ` (${companies.length})` : ''}
      </h2>
      {query.isPending && <p className="muted">Caricamento…</p>}
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isSuccess && companies.length === 0 && (
        <p className="muted">
          Nessuna azienda, per ora. Qui compaiono le aziende che hanno dato una delega e ti hanno
          approvato come persona della delega.
        </p>
      )}
      {companies.length > 0 && (
        <p className="muted">
          Solo i moduli compresi nelle deleghe che puoi usare. La lettura resta nell’attività di
          ogni azienda, una volta al giorno.
          {isCaa && (
            <>
              {' '}
              Per campagne PAC, pacchetti e scadenze c’è{' '}
              <Link to="/lavoro-aziende">Il lavoro sulle aziende</Link>.
            </>
          )}
        </p>
      )}
      {waiting.length > 0 && (
        <ul
          className="m-0 mb-4 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3"
          aria-label="Aziende con qualcosa da completare"
        >
          {(all ? waiting : waiting.slice(0, FIRST)).map((c) => (
            <Company key={c.orgId} company={c} />
          ))}
        </ul>
      )}
      {!all && waiting.length > FIRST && (
        <p>
          <Button type="button" variant="outline" onClick={() => setAll(true)}>
            Mostra tutte ({waiting.length})
          </Button>
        </p>
      )}
      {quiet.length > 0 && (
        <details className="mb-4" open={waiting.length === 0}>
          <summary className="flex min-h-11 cursor-pointer items-center">
            Senza nulla da completare ({quiet.length})
          </summary>
          <ul
            className="m-0 mt-2 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3"
            aria-label="Aziende senza nulla da completare"
          >
            {quiet.map((c) => (
              <Company key={c.orgId} company={c} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** Something could not be read: never put among the companies with nothing missing. */
function incomplete(c: FollowedCompany): boolean {
  return c.arrivalFailed || c.modules.some((m) => m.failed);
}

function Company({ company: c }: { company: FollowedCompany }) {
  // Not «nothing missing»: for some modules (the cellar) no rule can tell.
  const others = c.modules.filter((m) => !m.failed && m.items.length === 0);
  return (
    <li className="card m-0 min-w-0">
      <h3 className="mt-0 break-words">{c.name}</h3>
      {c.modules
        .filter((m) => m.failed || m.items.length > 0)
        .map((m) => (
          <Fragment key={m.id}>
            <h4 className="mt-3 mb-0 text-sm font-medium text-muted-foreground">{m.label}</h4>
            {m.failed && (
              <p className="error m-0" role="alert">
                Questo modulo non si è potuto leggere. Riprova tra poco.
              </p>
            )}
            <ul className="m-0 list-none p-0" aria-label={`${m.label}, ${c.name}`}>
              {m.items.map((i) => (
                <li key={i.key}>
                  <Link
                    to={delegatedPath(m.grantId, m.id, i.key)}
                    className="flex min-h-11 items-center justify-between gap-3"
                  >
                    <span>{i.label}</span>
                    <strong className="tabular-nums">{i.count}</strong>
                  </Link>
                  {i.detail && (
                    <span className="block text-sm text-muted-foreground">{i.detail}</span>
                  )}
                </li>
              ))}
            </ul>
          </Fragment>
        ))}
      <p className="mt-3 mb-0 text-sm text-muted-foreground">
        {c.arrivalFailed
          ? 'L’ultimo arrivo non si è potuto leggere.'
          : c.lastArrival
            ? `Ultimo arrivo: ${formatDateTime(c.lastArrival.at)}, ${c.lastArrival.moduleLabel}`
            : 'Ancora nessun dato arrivato.'}
        <br />
        {c.daysLeft <= 30
          ? `Delega in scadenza il ${formatDate(c.validUntil)}`
          : `Delega fino al ${formatDate(c.validUntil)}`}
      </p>
      {others.length > 0 && (
        <p className="m-0 flex flex-wrap items-center gap-x-4 text-sm">
          <span className="text-muted-foreground">Altri moduli:</span>
          {others.map((m) => (
            <Link
              key={m.id}
              to={delegatedPath(m.grantId, m.id)}
              className="inline-flex min-h-11 items-center"
            >
              {m.label}
            </Link>
          ))}
        </p>
      )}
      {c.modules.length === 0 && c.off.length === 0 && (
        <p className="m-0 text-sm text-muted-foreground">
          La delega non comprende moduli con dati raccolti.
        </p>
      )}
      {c.off.length > 0 && (
        <p className="m-0 text-sm text-muted-foreground">
          Nella delega ma non accesi nella dashboard dell’azienda: {c.off.join(', ')}.
        </p>
      )}
    </li>
  );
}
