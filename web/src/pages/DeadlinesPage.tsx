import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { describeError, type Me, allowsAll, reaches } from '../api/client';
import {
  CATEGORY_LABELS,
  CERTAINTY_HINTS,
  CERTAINTY_LABELS,
  CHANNEL_LABELS,
  daysLabel,
  deadlinesQuery,
  isoToItalian,
  OUTCOME_LABELS,
  sourceLink,
  type Deadline,
  type DeadlineCategory,
  type DeadlineCertainty,
  type DeadlineFilters,
  type SendLogEntry,
  type SendOutcome,
} from '../api/compliance';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

const CATEGORIES = Object.keys(CATEGORY_LABELS) as DeadlineCategory[];
/** «PAC» comes from the rules of the CAP (5C), «BANDO» from a call followed (7A-1): never by hand. */
const CHOOSABLE = CATEGORIES.filter(
  (c) => !['PAC', 'BANDO', 'RIFIUTI', 'HACCP', 'VITIVINICOLO', 'ACCISE'].includes(c),
);
const CERTAINTIES = Object.keys(CERTAINTY_LABELS) as DeadlineCertainty[];

/**
 * Fase 5C: how sure a CAP deadline is comes from its rule (a doubt is settled in the checklist of
 * the campaign); by hand it only becomes «informativa», or stops being one.
 */
function certaintiesFor(d: {
  certainty?: DeadlineCertainty | null;
  source?: { kind: string } | null;
}): DeadlineCertainty[] {
  // Fase 7C-3b-1: the term of a recall is confirmed in the recall, with its source.
  if (d.source?.kind === 'food_recall') {
    return d.certainty === 'CONFIRMED' ? CERTAINTIES : ['TO_VERIFY', 'INFORMATIONAL'];
  }
  if (d.source?.kind !== 'pac') return CERTAINTIES;
  const now = d.certainty ?? 'CONFIRMED';
  return now === 'INFORMATIONAL' ? ['TO_VERIFY', 'INFORMATIONAL'] : [now, 'INFORMATIONAL'];
}

/** P6: compliance deadlines; who manages them adds and closes them, a collaborator sees their own. */
export function DeadlinesPage({ me }: { me: Me }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  // Of everybody, or only those that refer to the person (the backend decides anyway).
  const canManage = reaches(me, 'compliance.manage', true);
  const manages = (d: Deadline) => reaches(me, 'compliance.manage', d.userId === me.userId);
  const [filters, setFilters] = useState<DeadlineFilters>({
    status: 'OPEN',
    category: '',
    certainty: '',
  });
  const [closing, setClosing] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['deadlines', me.current.orgId, filters],
    queryFn: () => api<Deadline[]>(deadlinesQuery(filters)),
  });

  const close = useMutation({
    mutationFn: (id: string) =>
      api(`/compliance/deadlines/${id}/close`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      setClosing(null);
      await queryClient.invalidateQueries({ queryKey: ['deadlines'] });
    },
  });

  // Fase 1B: confirmed, to be checked, or for information only.
  const certainty = useMutation({
    mutationFn: (input: { id: string; certainty: DeadlineCertainty }) =>
      api(`/compliance/deadlines/${input.id}/certainty`, {
        method: 'POST',
        body: { certainty: input.certainty },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['deadlines'] });
    },
  });

  return (
    <>
      <h1>Scadenze</h1>
      <div className="filters">
        <label>
          Stato
          <select
            value={filters.status}
            onChange={(e) =>
              setFilters((f) => ({ ...f, status: e.target.value as DeadlineFilters['status'] }))
            }
          >
            <option value="OPEN">Aperte</option>
            <option value="CLOSED">Chiuse</option>
            <option value="">Tutte</option>
          </select>
        </label>
        <label>
          Categoria
          <select
            value={filters.category}
            onChange={(e) =>
              setFilters((f) => ({ ...f, category: e.target.value as DeadlineCategory | '' }))
            }
          >
            <option value="">Tutte</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Affidabilità
          <select
            value={filters.certainty}
            onChange={(e) =>
              setFilters((f) => ({ ...f, certainty: e.target.value as DeadlineCertainty | '' }))
            }
          >
            <option value="">Tutte</option>
            {CERTAINTIES.map((c) => (
              <option key={c} value={c}>
                {CERTAINTY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
      </div>

      {query.isError && (
        <p className="error" role="alert">
          {describeError(query.error)}
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      {query.data && query.data.length === 0 && <p className="muted">Nessuna scadenza.</p>}
      {query.data && query.data.length > 0 && (
        <table className="list">
          <thead>
            <tr>
              <th scope="col">Scadenza</th>
              <th scope="col">Categoria</th>
              <th scope="col">Titolo</th>
              <th scope="col">Affidabilità</th>
              {canManage && <th scope="col">Azioni</th>}
            </tr>
          </thead>
          <tbody>
            {query.data.map((d) => (
              <tr key={d.id}>
                <td>
                  {isoToItalian(d.dueDate)}
                  <br />
                  {d.status === 'OPEN' ? (
                    <span className={`state ${d.daysLeft < 0 ? 'state-failed' : ''}`}>
                      {daysLabel(d.daysLeft)}
                    </span>
                  ) : (
                    <span className="state state-completed">chiusa</span>
                  )}
                </td>
                <td>{CATEGORY_LABELS[d.category]}</td>
                <td>
                  {d.title}
                  {d.notes && <div className="muted">{d.notes}</div>}
                  {d.source && <SourceNote source={d.source} />}
                </td>
                <td>
                  {manages(d) && d.status === 'OPEN' ? (
                    <select
                      aria-label={`Affidabilità di ${d.title}`}
                      value={d.certainty ?? 'CONFIRMED'}
                      disabled={certainty.isPending}
                      onChange={(e) =>
                        certainty.mutate({
                          id: d.id,
                          certainty: e.target.value as DeadlineCertainty,
                        })
                      }
                    >
                      {certaintiesFor(d).map((c) => (
                        <option key={c} value={c}>
                          {CERTAINTY_LABELS[c]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className={`state ${d.certainty === 'TO_VERIFY' ? 'state-failed' : ''}`}>
                      {CERTAINTY_LABELS[d.certainty ?? 'CONFIRMED']}
                    </span>
                  )}
                </td>
                {canManage && (
                  <td>
                    {manages(d) &&
                      d.status === 'OPEN' &&
                      d.certainty === 'TO_VERIFY' &&
                      d.source?.kind !== 'pac' &&
                      d.source?.kind !== 'food_recall' && (
                        <button
                          type="button"
                          aria-label={`Conferma ${d.title}`}
                          disabled={certainty.isPending}
                          onClick={() => certainty.mutate({ id: d.id, certainty: 'CONFIRMED' })}
                        >
                          Conferma
                        </button>
                      )}{' '}
                    {manages(d) &&
                      d.status === 'OPEN' &&
                      (closing === d.id ? (
                        <span className="actions">
                          <button
                            type="button"
                            disabled={close.isPending}
                            onClick={() => close.mutate(d.id)}
                          >
                            Conferma chiusura
                          </button>
                          <button type="button" className="link" onClick={() => setClosing(null)}>
                            Annulla
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setClosing(d.id)}
                        >
                          Chiudi
                        </button>
                      ))}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {(close.isError || certainty.isError) && (
        <p className="error" role="alert">
          {describeError(close.error ?? certainty.error)}
        </p>
      )}
      {canManage && <NewDeadlineForm />}
      {allowsAll(me, 'compliance.manage') && <SendLog />}
    </>
  );
}

/** Fase 2C: the date of this deadline comes from a document or a practice. */
function SourceNote({ source }: { source: NonNullable<Deadline['source']> }) {
  const link = sourceLink(source);
  return (
    <div className="muted">{link.to ? <Link to={link.to}>{link.label}</Link> : link.label}</div>
  );
}

const OUTCOMES = Object.keys(OUTCOME_LABELS) as SendOutcome[];

const WHEN = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  dateStyle: 'short',
  timeStyle: 'short',
});

/**
 * Fase 2C: the notices sent by the platform (promemoria, cambi di stato, richieste): when, to
 * whom, on which channel, how it went. Never their text.
 */
function SendLog() {
  const { api } = useSession();
  const [outcome, setOutcome] = useState<SendOutcome | ''>('');
  const [error, setError] = useState<string | null>(null);
  const filter = outcome ? `?outcome=${outcome}` : '';
  const log = useQuery({
    queryKey: ['notification-log', outcome],
    queryFn: () => api<SendLogEntry[]>(`/notifications/log${filter}`),
    retry: false,
  });
  const exportCsv = async () => {
    setError(null);
    try {
      const file = await api<{ title: string; csv: string }>(`/notifications/log/export${filter}`);
      saveBlob(new Blob([file.csv], { type: 'text/csv;charset=utf-8' }), 'registro-invii.csv');
    } catch (err: unknown) {
      setError(describeError(err));
    }
  };
  // An older backend has no send log: nothing is shown.
  if (log.isError) return null;
  return (
    <section className="card" aria-labelledby="send-log">
      <h2 id="send-log">Invii</h2>
      <p className="muted">
        Gli avvisi mandati dalla piattaforma: quando, a chi, su quale canale e com&apos;è andata. Il
        testo degli avvisi non viene conservato.
      </p>
      <div className="filters">
        <label>
          Esito
          <select value={outcome} onChange={(e) => setOutcome(e.target.value as SendOutcome | '')}>
            <option value="">Tutti</option>
            {OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {OUTCOME_LABELS[o]}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="secondary" onClick={() => void exportCsv()}>
          Esporta CSV
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {log.isPending && <p className="muted">Caricamento…</p>}
      {log.data && log.data.length === 0 && <p className="muted">Ancora nessun invio.</p>}
      {log.data && log.data.length > 0 && (
        <table className="list cards" aria-label="Registro degli invii">
          <thead>
            <tr>
              <th scope="col">Quando</th>
              <th scope="col">Avviso</th>
              <th scope="col">Persona</th>
              <th scope="col">Canale</th>
              <th scope="col">Esito</th>
            </tr>
          </thead>
          <tbody>
            {log.data.map((e) => (
              <tr key={e.id}>
                <td data-label="Quando">{WHEN.format(new Date(e.createdAt))}</td>
                <td data-label="Avviso">{e.notice}</td>
                <td data-label="Persona">{e.person?.label ?? <span className="muted">—</span>}</td>
                <td data-label="Canale">{CHANNEL_LABELS[e.channel] ?? e.channel}</td>
                <td data-label="Esito">
                  <span
                    className={`state ${e.outcome === 'FAILED' ? 'state-failed' : e.outcome === 'SENT' ? 'state-completed' : ''}`}
                  >
                    {OUTCOME_LABELS[e.outcome] ?? e.outcome}
                  </span>
                  {e.error && <div className="muted">{e.error}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function NewDeadlineForm() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<DeadlineCategory>('DURC');
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [certainty, setCertainty] = useState<DeadlineCertainty>('CONFIRMED');

  const create = useMutation({
    mutationFn: () =>
      api<Deadline>('/compliance/deadlines', {
        method: 'POST',
        body: {
          category,
          title: title.trim(),
          dueDate,
          certainty,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        },
      }),
    onSuccess: async () => {
      setTitle('');
      setDueDate('');
      setNotes('');
      setCertainty('CONFIRMED');
      await queryClient.invalidateQueries({ queryKey: ['deadlines'] });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <form className="card form" onSubmit={submit} aria-labelledby="new-deadline">
      <h2 id="new-deadline">Nuova scadenza</h2>
      <label htmlFor="category">Categoria</label>
      <select
        id="category"
        value={category}
        onChange={(e) => setCategory(e.target.value as DeadlineCategory)}
      >
        {CHOOSABLE.map((c) => (
          <option key={c} value={c}>
            {CATEGORY_LABELS[c]}
          </option>
        ))}
      </select>
      <label htmlFor="title">Titolo</label>
      <input
        id="title"
        maxLength={200}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Es. DURC annuale"
      />
      <label htmlFor="due">Data di scadenza</label>
      <input id="due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
      <label htmlFor="certainty">Affidabilità</label>
      <select
        id="certainty"
        value={certainty}
        onChange={(e) => setCertainty(e.target.value as DeadlineCertainty)}
      >
        {CERTAINTIES.map((c) => (
          <option key={c} value={c}>
            {CERTAINTY_LABELS[c]} — {CERTAINTY_HINTS[c]}
          </option>
        ))}
      </select>
      <label htmlFor="notes">Note (facoltative)</label>
      <input id="notes" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <p className="muted">
        Non inserire informazioni sanitarie: per le visite mediche basta la data.
      </p>
      <button type="submit" disabled={!title.trim() || !dueDate || create.isPending}>
        Aggiungi scadenza
      </button>
      {create.isError && (
        <p className="error" role="alert">
          {describeError(create.error)}
        </p>
      )}
      {create.isSuccess && (
        <p role="status">
          {create.data?.certainty === 'INFORMATIONAL'
            ? 'Scadenza aggiunta come informativa: nessun promemoria.'
            : 'Scadenza aggiunta: riceverai i promemoria.'}
        </p>
      )}
    </form>
  );
}
