import { useQuery } from '@tanstack/react-query';
import { Calendar, Folder, ArrowUpRight } from 'lucide-react';
import { useMemo, useState } from 'react';

import { api } from '@/api/demo-client';
import { ScreenHeader } from '@/design-system/ScreenHeader';
import { weekOf } from '@/features/attivita/week';

import '@/design-system/header.css';
import '@/features/attivita/activity.css';

export function DemoActivityPage() {
  const activity = useQuery({
    queryKey: ['activity'],
    queryFn: () => api.getActivity(),
  });
  const [selectedIso, setSelectedIso] = useState<string | null>(null);
  const [practiceNotice, setPracticeNotice] = useState(false);

  const today = activity.data ? new Date(`${activity.data.today}T00:00:00`) : new Date();
  const week = useMemo(() => weekOf(today), [activity.data?.today]);
  const activeIso = selectedIso ?? activity.data?.today ?? week.find((day) => day.isToday)?.iso;
  const plan = activity.data?.days.find((day) => day.iso === activeIso);

  return (
    <main className="activity">
      {activity.isPending && <p className="activity__status">Caricamento…</p>}
      {activity.isError && (
        <p className="activity__status" role="alert">
          I dati dimostrativi non sono disponibili.
        </p>
      )}
      {activity.data && (
        <>
          <ScreenHeader organizationName={activity.data.organization.name} />
          <h1 className="activity__title">Attività</h1>
          <p className="activity__subtitle">Scadenze, pratiche e prossimi impegni</p>

          <div className="activity-week" role="group" aria-label="Settimana">
            {week.map((day) => (
              <button
                key={day.iso}
                type="button"
                className="activity-week__day"
                aria-pressed={day.iso === activeIso}
                aria-label={`${day.letter} ${day.day}`}
                onClick={() => {
                  setSelectedIso(day.iso);
                  setPracticeNotice(false);
                }}
              >
                <span className="activity-week__letter">{day.letter}</span>
                <span className="activity-week__num">{day.day}</span>
              </button>
            ))}
          </div>

          <div className="activity-counts">
            <span>
              <Calendar size={16} aria-hidden />
              {plan?.deadlineCount ?? 0} scadenze
            </span>
            <span>
              <Folder size={16} aria-hidden />
              {plan?.practiceCount ?? 0} pratiche
            </span>
          </div>

          {plan?.featuredPractice ? (
            <>
              <button
                type="button"
                className="activity-practice"
                onClick={() => setPracticeNotice(true)}
              >
                <span className="activity-practice__icon">
                  <ArrowUpRight size={18} aria-hidden />
                </span>
                <span className="activity-practice__body">
                  <p className="activity-practice__name">{plan.featuredPractice.name}</p>
                  <p className="activity-practice__meta">
                    {plan.featuredPractice.statusLabel} · {plan.featuredPractice.documentsLabel}
                  </p>
                </span>
                <span aria-hidden="true">›</span>
              </button>
              {practiceNotice && (
                <p className="activity-provisional" role="status">
                  Il dettaglio della pratica è provvisorio: nessuna modifica viene salvata.
                </p>
              )}
            </>
          ) : (
            <p className="activity-empty">Nessuna pratica in evidenza per questo giorno.</p>
          )}

          <div className="activity-todo-head">
            <h2>Da fare</h2>
            <span>{plan?.todos.length ?? 0}</span>
          </div>
          {(plan?.todos.length ?? 0) === 0 ? (
            <p className="activity-empty">Nessuna attività per questo giorno.</p>
          ) : (
            <ul className="activity-todo">
              {plan?.todos.map((item) => (
                <li key={item.id} className="activity-todo__item">
                  <span
                    className={
                      item.status === 'done'
                        ? 'activity-todo__mark activity-todo__mark--done'
                        : 'activity-todo__mark'
                    }
                    aria-hidden="true"
                  >
                    {item.status === 'done' ? '✓' : ''}
                  </span>
                  <div>
                    <p className="activity-todo__title">{item.title}</p>
                    {item.detail && <p className="activity-todo__detail">{item.detail}</p>}
                  </div>
                  <span className={`activity-todo__badge activity-todo__badge--${item.status}`}>
                    {item.statusLabel}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}
