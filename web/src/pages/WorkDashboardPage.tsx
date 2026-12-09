import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';

import { describeError } from '../api/client';
import { type DashboardDeadline, type WorkDashboard } from '../api/delegations';
import { formatDate } from '../api/practices';
import { useSession } from '../session/session';

/**
 * Fase 6C-1 (PAC-10): the work on the assisted companies, for the person signed in. Only the
 * companies whose delegation the person can use now; every line opens the campaign through the
 * delegation. Reading it is recorded in the activity of each company, once a day.
 */

const campaignLink = (grantId: string, campaignId: string) =>
  `/deleghe/${grantId}/campagne-pac?campagna=${campaignId}&da=cruscotto`;

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function dueText(dueDate: string | null, overdue: boolean): string {
  if (!dueDate) return 'senza data';
  return overdue ? `scaduta il ${formatDate(dueDate)}` : `entro il ${formatDate(dueDate)}`;
}

function DeadlineText({ d }: { d: DashboardDeadline }) {
  return (
    <>
      {d.title} —{' '}
      {d.overdue ? <strong>scaduta il {formatDate(d.dueDate)}</strong> : formatDate(d.dueDate)}
      {d.certainty === 'TO_VERIFY' && <span className="muted"> (da verificare)</span>}
      {d.certainty === 'INFORMATIONAL' && <span className="muted"> (informativa)</span>}
    </>
  );
}

function Summary({ data }: { data: WorkDashboard }) {
  const s = data.summary;
  const tiles: Array<[string, string]> = [
    [
      'Aziende assistite',
      `${s.companies}${s.withPac < s.companies ? ` (${s.withPac} con le campagne PAC)` : ''}`,
    ],
    ['Campagne bloccate', String(s.blocked)],
    ['Richieste senza risposta', String(s.requestsWaiting)],
    ['Pacchetti da approvare / da scaricare', `${s.packagesToApprove} / ${s.packagesToDownload}`],
    ['Anomalie aperte (in ritardo)', `${s.anomaliesOpen} (${s.anomaliesOverdue})`],
    [
      `Scadenze PAC scadute / prossimi ${data.horizonDays} giorni`,
      `${s.deadlinesOverdue} / ${s.deadlinesNext}`,
    ],
  ];
  return (
    <section aria-labelledby="summary-title">
      <h2 id="summary-title">Riepilogo</h2>
      <dl
        className="m-0 grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
        aria-label="Riepilogo del lavoro"
      >
        {tiles.map(([label, value]) => (
          <div key={label} className="card m-0">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="m-0 text-xl font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {s.campaigns.length > 0 && (
        <p>
          Campagne dell’anno:{' '}
          {s.campaigns.map((c, i) => (
            <span key={c.state}>
              {i > 0 && ' · '}
              {c.label} {c.count}
            </span>
          ))}
        </p>
      )}
    </section>
  );
}

function Companies({ data }: { data: WorkDashboard }) {
  return (
    <section aria-labelledby="companies-title">
      <h2 id="companies-title">Aziende</h2>
      <ul className="plain" aria-label="Avanzamento per azienda">
        {data.companies.map((c) => (
          <li key={c.grantId} className="card">
            <h3>{c.name}</h3>
            {!c.pac && <p className="muted">La delega non comprende le campagne PAC.</p>}
            {c.pacOff && <p className="muted">L’azienda non ha attivato le campagne PAC.</p>}
            {c.pac && !c.pacOff && (
              <>
                <p>
                  {c.campaign ? (
                    <>
                      <Link to={campaignLink(c.grantId, c.campaign.id)}>
                        Campagna {c.campaign.year}
                      </Link>
                      : <strong>{c.campaign.stateLabel}</strong>
                      {' · '}
                      {c.campaign.blockers === 0
                        ? 'nulla blocca «pronta»'
                        : `${plural(c.campaign.blockers, 'adempimento blocca', 'adempimenti bloccano')} «pronta»`}
                    </>
                  ) : (
                    'Nessuna campagna PAC ancora.'
                  )}
                </p>
                <p className="muted">
                  {plural(
                    c.requests.waiting,
                    'richiesta senza risposta',
                    'richieste senza risposta',
                  )}
                  {c.requests.oldestWaitingDays !== null &&
                    ` (la più vecchia da ${plural(c.requests.oldestWaitingDays, 'giorno', 'giorni')})`}
                  {' · '}
                  {plural(c.packages.toApprove, 'pacchetto da approvare', 'pacchetti da approvare')}
                  , {c.packages.toDownload} da scaricare
                  {' · '}
                  {plural(c.anomalies.open, 'anomalia aperta', 'anomalie aperte')}
                  {c.anomalies.overdue > 0 && `, ${c.anomalies.overdue} in ritardo`}
                </p>
                {c.nextDeadline && (
                  <p>
                    Prossima scadenza PAC: <DeadlineText d={c.nextDeadline} />
                  </p>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Queues({ data }: { data: WorkDashboard }) {
  const { requests, packages, anomalies } = data.queues;
  return (
    <section aria-labelledby="queues-title">
      <h2 id="queues-title">Code</h2>
      <h3>Richieste senza risposta</h3>
      {requests.length === 0 ? (
        <p className="muted">Nessuna.</p>
      ) : (
        <ul aria-label="Richieste senza risposta">
          {requests.map((r) => (
            <li key={r.id}>
              <Link to={campaignLink(r.grantId, r.campaignId)}>
                {r.company}, campagna {r.year}
              </Link>
              : «{r.message}» — da {plural(r.ageDays, 'giorno', 'giorni')},{' '}
              {r.overdue ? <strong>{dueText(r.dueDate, true)}</strong> : dueText(r.dueDate, false)}
            </li>
          ))}
        </ul>
      )}
      <h3>Pacchetti in attesa</h3>
      {packages.length === 0 ? (
        <p className="muted">Nessuno.</p>
      ) : (
        <ul aria-label="Pacchetti in attesa">
          {packages.map((p) => (
            <li key={p.id}>
              <Link to={campaignLink(p.grantId, p.campaignId)}>
                {p.company}, campagna {p.year}
              </Link>
              : {p.stateLabel.toLowerCase()} — preparato il {formatDate(p.createdAt)}
            </li>
          ))}
        </ul>
      )}
      <h3>Anomalie aperte</h3>
      {anomalies.length === 0 ? (
        <p className="muted">Nessuna.</p>
      ) : (
        <ul aria-label="Anomalie aperte">
          {anomalies.map((a) => (
            <li key={a.id}>
              <Link to={campaignLink(a.grantId, a.campaignId)}>
                {a.company}, campagna {a.year}
              </Link>
              : {a.kindLabel} ({a.source}) —{' '}
              {a.overdue ? <strong>{dueText(a.dueDate, true)}</strong> : dueText(a.dueDate, false)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function WorkDashboardPage() {
  const { api } = useSession();
  const query = useQuery({
    queryKey: ['grants', 'work-dashboard'],
    queryFn: () => api<WorkDashboard>('/grants/work-dashboard'),
  });
  const data = query.data;
  return (
    <>
      <h1>Il lavoro sulle aziende</h1>
      <p className="muted">
        Le campagne PAC, le richieste, i pacchetti, le anomalie e le scadenze delle aziende che puoi
        seguire tramite le loro deleghe. Solo le aziende di «Aziende assistite»; la lettura resta
        nell’attività di ogni azienda, una volta al giorno.
      </p>
      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {data && data.companies.length === 0 && (
        <p className="muted">Nessuna azienda da seguire, per ora.</p>
      )}
      {data && data.companies.length > 0 && (
        <>
          <Summary data={data} />
          <Queues data={data} />
          <section aria-labelledby="deadlines-title">
            <h2 id="deadlines-title">Scadenze PAC</h2>
            {data.deadlines.length === 0 ? (
              <p className="muted">
                Nessuna scadenza PAC scaduta o nei prossimi {data.horizonDays} giorni.
              </p>
            ) : (
              <ul aria-label="Scadenze PAC">
                {data.deadlines.map((d, i) => (
                  <li key={`${d.orgId}-${i}`}>
                    {d.company}: <DeadlineText d={d} />
                  </li>
                ))}
              </ul>
            )}
          </section>
          <Companies data={data} />
        </>
      )}
    </>
  );
}
