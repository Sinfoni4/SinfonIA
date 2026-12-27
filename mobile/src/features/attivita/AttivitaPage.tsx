import { useQuery } from '@tanstack/react-query';
import { Calendar, Folder } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';

import { agendaItems, type AgendaItem } from './agenda';
import { isoDay, weekOf } from './week';

import type { MiniAppSummary } from '@/api/miniapp-summary';

import { featureOn } from '@/api/http';
import { dayLabel, PRACTICE_STATES } from '@/api/practices';
import { LoadProblem } from '@/design-system/LoadProblem';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { useMe, useSession } from '@/session/session';

import './activity.css';
import '@/features/documenti/documenti.css';

/** Il server manda al massimo 20 voci per elenco. */
const LIST = 20;

const count = (n: number, one: string, many: string, more: boolean) =>
  `${more ? 'almeno ' : ''}${n} ${n === 1 ? one : many}`;

function Item({ item }: { item: AgendaItem }) {
  const body = (
    <>
      <span className="activity-todo__mark" aria-hidden="true" />
      <span className="activity-todo__text">
        <span className="activity-todo__title">{item.title}</span>
        {item.detail && <span className="activity-todo__detail">{item.detail}</span>}
      </span>
      <span className={`activity-todo__badge activity-todo__badge--${item.tone}`}>
        {item.badge}
      </span>
    </>
  );
  return (
    <li>
      {item.practiceId ? (
        <Link className="activity-todo__item" to={`/pratiche/${item.practiceId}`}>
          {body}
        </Link>
      ) : (
        <div className="activity-todo__item">{body}</div>
      )}
    </li>
  );
}

/** Che cosa c'è da fare e le pratiche aperte: GET /miniapp/summary, la stessa della Home. */
export function AttivitaPage() {
  const me = useMe();
  const { api } = useSession();
  const { orgId } = me.current;
  const summary = useQuery({
    queryKey: [orgId, 'summary'],
    queryFn: () => api<MiniAppSummary>('/miniapp/summary'),
  });
  const [day, setDay] = useState<string | null>(null);

  const now = new Date();
  const s = summary.data;
  const all = s ? agendaItems(s, isoDay(now)) : [];
  const shown = day ? all.filter((item) => item.date === day) : all;
  const busy = new Set(all.map((item) => item.date));
  // Le scadenze solo informative si elencano, non si contano, come nella Home.
  const due = s?.deadlines.filter((d) => d.certainty !== 'INFORMATIONAL').length ?? 0;
  const cut =
    s !== undefined && [s.deadlines, s.requests, s.toConfirm].some((list) => list.length >= LIST);

  const deadlinesOn = featureOn(me, 'deadlines');
  const documentsOn = featureOn(me, 'documents');
  const subtitle = deadlinesOn
    ? documentsOn
      ? 'Scadenze dei prossimi 30 giorni, documenti e pratiche'
      : 'Scadenze dei prossimi 30 giorni e pratiche'
    : documentsOn
      ? 'Documenti e pratiche'
      : 'Le pratiche aperte';
  return (
    <main className="activity">
      <OrganizationHeader />
      <h1 className="activity__title">Attività</h1>
      <p className="activity__subtitle">{subtitle}</p>

      <div className="activity-week" role="group" aria-label="Settimana">
        {weekOf(now).map((d) => (
          <button
            key={d.iso}
            type="button"
            className="activity-week__day"
            aria-pressed={d.iso === day}
            aria-current={d.isToday ? 'date' : undefined}
            aria-label={`${dayLabel(d.iso)}${d.isToday ? ', oggi' : ''}${
              busy.has(d.iso) ? ', con impegni' : ''
            }`}
            onClick={() => setDay(d.iso === day ? null : d.iso)}
          >
            <span className="activity-week__letter">{d.letter}</span>
            <span className="activity-week__num">{d.day}</span>
            <span
              className={`activity-week__dot${busy.has(d.iso) ? ' activity-week__dot--on' : ''}`}
            />
          </button>
        ))}
      </div>

      {summary.isPending && <p className="activity__status">Caricamento…</p>}
      {summary.isError && !s && (
        <LoadProblem error={summary.error} onRetry={() => void summary.refetch()} />
      )}
      {s && (
        <>
          {summary.isError && (
            <p className="activity__status" role="status">
              Dati non aggiornati: il servizio non risponde.
            </p>
          )}
          <div className="activity-counts">
            {deadlinesOn && (
              <span>
                <Calendar size={16} aria-hidden />
                {count(due, 'scadenza', 'scadenze', s.deadlines.length >= LIST)}
              </span>
            )}
            <span>
              <Folder size={16} aria-hidden />
              {count(
                s.practices.length,
                'pratica aperta',
                'pratiche aperte',
                s.practices.length >= LIST,
              )}
            </span>
          </div>

          <section aria-labelledby="da-fare">
            <div className="activity-todo-head">
              <h2 id="da-fare">{day ? `Da fare il ${dayLabel(day)}` : 'Da fare'}</h2>
              {day ? (
                <button type="button" className="activity-all" onClick={() => setDay(null)}>
                  Mostra tutto
                </button>
              ) : (
                <span>{shown.length}</span>
              )}
            </div>
            {shown.length === 0 ? (
              <p className="activity-empty">
                {day ? 'Niente per questo giorno.' : 'Niente da fare.'}
              </p>
            ) : (
              <ul className="activity-todo">
                {shown.map((item) => (
                  <Item key={item.id} item={item} />
                ))}
              </ul>
            )}
            {cut && (
              <p className="activity-empty">
                Qui ci sono le prime 20 voci di ogni tipo: le altre sono nella dashboard.
              </p>
            )}
          </section>

          {!day && (
            <section aria-labelledby="pratiche-aperte">
              <div className="activity-todo-head">
                <h2 id="pratiche-aperte">Pratiche aperte</h2>
                <Link to="/documenti" className="activity-all">
                  Tutte
                </Link>
              </div>
              {s.practices.length === 0 && (
                <p className="activity-empty">Nessuna pratica aperta.</p>
              )}
              {s.practices.map((p) => (
                <Link key={p.id} to={`/pratiche/${p.id}`} className="activity-practice">
                  <span className="activity-practice__icon">
                    <Folder size={18} aria-hidden />
                  </span>
                  <span className="activity-practice__body">
                    <span className="activity-practice__name">{p.name}</span>
                    <span className="activity-practice__meta">
                      {PRACTICE_STATES[p.status]}
                      {p.documents.expected > 0 &&
                        ` · ${p.documents.confirmed} di ${p.documents.expected} documenti presenti`}
                    </span>
                  </span>
                  <span aria-hidden="true">›</span>
                </Link>
              ))}
            </section>
          )}
        </>
      )}
    </main>
  );
}
