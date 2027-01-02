import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { describeError, ROLE_LABELS, type Me, allows, reaches } from '../api/client';
import { logoSrc, type OrganizationLogo } from '../api/logo';
import {
  deadlineWhen,
  describeFeed,
  KIND_LABELS,
  greeting,
  monthName,
  plural,
  shortDate,
  weekdayName,
  weekOf,
  type MiniAppSummary,
} from '../api/miniapp';
import {
  isClosed,
  STATE_LABELS,
  type DocumentChecklist,
  type DocumentRequest,
  type PracticeDetail,
} from '../api/practices';
import { DictateButton, withDictated } from '../components/DictateButton';
import { useSession } from '../session/session';

import { useUnreadCommunications } from './CommunicationsScreen';
import {
  ArrowIcon,
  BackIcon,
  CalendarIcon,
  CalendarPlusIcon,
  CameraIcon,
  CheckIcon,
  ClockIcon,
  DocIcon,
  FolderIcon,
  FolderPlusIcon,
  InboxIcon,
  Logo,
  MenuIcon,
  PersonIcon,
  PlusIcon,
  SendIcon,
  UploadIcon,
} from './icons';

import type { SheetIntent } from './MiniApp';

export function useSummary(me: Me) {
  const { api } = useSession();
  return useQuery({
    queryKey: ['miniapp', me.current.orgId, 'summary'],
    queryFn: () => api<MiniAppSummary>('/miniapp/summary'),
    enabled: allows(me, 'practice.read'),
  });
}

function Week({ summary, today }: { summary: MiniAppSummary | undefined; today: Date }) {
  const days = weekOf(today, summary?.deadlines ?? []);
  return (
    <nav className="ma-week" aria-label="Settimana">
      {days.map((d) => (
        <div
          key={d.iso}
          className={d.today ? 'today' : undefined}
          aria-current={d.today ? 'date' : undefined}
        >
          <small>{d.letter}</small>
          <span>{d.day}</span>
          {(d.hasDeadline || d.today) && <i aria-hidden="true" />}
        </div>
      ))}
    </nav>
  );
}

function Problem({ error }: { error: unknown }) {
  return (
    <p className="ma-message error" role="alert">
      {describeError(error)}
    </p>
  );
}

/** One command of the home: an icon above, the name below (a link or a button). */
function Card({
  icon,
  label,
  count,
  to,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  count?: number;
  to?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="ma-cmd-top">
        {icon}
        {count !== undefined && count > 0 && <span className="ma-count">{count}</span>}
      </span>
      <span className="ma-cmd-label">{label}</span>
    </>
  );
  return to ? (
    <Link to={to} className="ma-cmd">
      {body}
    </Link>
  ) : (
    <button type="button" className="ma-cmd" onClick={onClick}>
      {body}
    </button>
  );
}

/**
 * «Oggi»: SinfonIA and the organization, a short greeting with what waits for the person, six
 * commands and a line for the assistant (as in the minimal mockup of 2026-11-19).
 */
export function TodayScreen({ me, openSheet }: { me: Me; openSheet: (i: SheetIntent) => void }) {
  const query = useSummary(me);
  const { api } = useSession();
  // The logo set from the platform console; without it (or with an older server) the initials.
  const logo = useQuery({
    queryKey: ['miniapp', me.current.orgId, 'logo'],
    queryFn: () => api<OrganizationLogo | null>('/organization/logo'),
    staleTime: 10 * 60 * 1000,
    retry: false,
  });
  const navigate = useNavigate();
  const [question, setQuestion] = useState('');
  const s = query.data;
  const today = new Date();
  const org = me.organizations.find((o) => o.orgId === me.current.orgId);
  // A4-1: only what the person may do; who reads no practice has the functions of the sector.
  const practices = allows(me, 'practice.read');
  const aiOn = !(me.current.disabledFeatures ?? []).includes('ai_chat');
  // Fase 1B: deadlines for information only are listed, never counted.
  const counted = (s?.deadlines ?? []).filter((d) => d.certainty !== 'INFORMATIONAL');
  const week = counted.filter((d) => d.daysLeft <= 7);
  const overdue = counted.filter((d) => d.daysLeft < 0);
  // Fase 2E: the communications of the networks still to read.
  const unread = useUnreadCommunications(me);

  const ask = (event: FormEvent) => {
    event.preventDefault();
    if (!question.trim()) return;
    void navigate('/tg/assistente', { state: { question: question.trim() } });
  };

  return (
    <div className="ma-home">
      <header className="ma-top">
        <span className="ma-brand">
          <Logo size={30} label={false} />
          SinfonIA
        </span>
        <button
          type="button"
          className="ma-iconbtn ghost"
          aria-label="Altre azioni"
          onClick={() => openSheet({ kind: 'menu' })}
        >
          <MenuIcon size={24} />
        </button>
      </header>

      <p className="ma-org">
        {logo.data ? (
          <img className="ma-org-logo" src={logoSrc(logo.data)} alt="" />
        ) : (
          <span className="ma-org-mark" aria-hidden="true">
            {initials(org?.name ?? '')}
          </span>
        )}
        <span>
          <strong>{org?.name ?? 'La tua organizzazione'}</strong>
          <small>{ROLE_LABELS[me.current.role].toLowerCase()}</small>
        </span>
      </p>

      <section className="ma-hello" aria-label="Riepilogo">
        <h1>{greeting(today.getHours())}!</h1>
        {query.isError && <Problem error={query.error} />}
        {s && (
          <p>
            Hai {plural(week.length, 'scadenza', 'scadenze')},{' '}
            {plural(s.requests.length, 'documento', 'documenti')} da mandare e{' '}
            {plural(s.practices.length, 'pratica', 'pratiche')} in corso.
          </p>
        )}
        <span className="ma-stamp">
          {weekdayName(today)} {today.getDate()} {monthName(today).toLowerCase()}
          {overdue.length > 0 && ` · ${plural(overdue.length, 'scaduta', 'scadute')}`}
        </span>
      </section>

      {unread > 0 && (
        <section className="ma-feed" aria-label="Comunicazioni">
          <Link to="/tg/comunicazioni" className="ma-feed-item">
            <p>
              <strong>{unread === 1 ? '1 comunicazione' : `${unread} comunicazioni`}</strong> delle
              tue reti da leggere
            </p>
            <ArrowIcon size={16} />
          </Link>
        </section>
      )}

      {s && s.feed.length > 0 && (
        <section className="ma-feed" aria-label="Novità">
          {s.feed.slice(0, 2).map((f, i) => {
            const line = describeFeed(f);
            return (
              <Link
                key={`${f.at}-${i}`}
                to={`/tg/pratiche/${f.practiceId}`}
                className="ma-feed-item"
              >
                <p>
                  <strong>{line.title}</strong> {line.text}
                </p>
                <ArrowIcon size={16} />
              </Link>
            );
          })}
        </section>
      )}

      <nav className="ma-grid" aria-label="Comandi">
        {practices && allows(me, 'attachment.create') && (
          <Card
            icon={<CameraIcon size={22} />}
            label="Manda documento"
            onClick={() => openSheet({ kind: 'upload' })}
          />
        )}
        {allows(me, 'practice.create') && (
          <Card
            icon={<FolderPlusIcon size={22} />}
            label="Nuova pratica"
            onClick={() => openSheet({ kind: 'practice' })}
          />
        )}
        {practices && (
          <>
            <Card
              icon={<FolderIcon size={22} />}
              label="Le mie pratiche"
              count={s?.practices.length}
              to="/tg/pratiche"
            />
            <Card
              icon={<CalendarIcon size={22} />}
              label="Agenda"
              count={week.length}
              to="/tg/agenda"
            />
          </>
        )}
        {reaches(me, 'compliance.manage', true) ? (
          <Card
            icon={<CalendarPlusIcon size={22} />}
            label="Nuova scadenza"
            onClick={() => openSheet({ kind: 'deadline' })}
          />
        ) : (
          practices && (
            <Card
              icon={<InboxIcon size={22} />}
              label="Documenti richiesti"
              count={s?.requests.length}
              to="/tg/agenda"
            />
          )
        )}
        {allows(me, 'assistance.request') && (
          <Card
            icon={<PersonIcon size={22} />}
            label="Parla con un operatore"
            onClick={() => openSheet({ kind: 'operator' })}
          />
        )}
      </nav>

      {practices && (
        <form className="ma-ask" onSubmit={ask}>
          <label className="ma-sr-only" htmlFor="ma-ask-text">
            Domanda per l’assistente
          </label>
          <input
            id="ma-ask-text"
            value={question}
            maxLength={2000}
            autoComplete="off"
            placeholder={aiOn ? 'Chiedi all’assistente…' : 'Scrivi un comando…'}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <DictateButton
            variant="miniapp"
            onText={(heard) => setQuestion((q) => withDictated(q, heard, 2000))}
          />
          <button type="submit" aria-label="Invia all’assistente" disabled={!question.trim()}>
            <SendIcon size={20} />
          </button>
        </form>
      )}
    </div>
  );
}

/** Two letters for the organization, until it has a logo of its own. */
function initials(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .split(' ')
    .filter((w) => w.length > 2 || /^\p{Lu}/u.test(w));
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2);
  return letters.toUpperCase();
}

/** «Le mie pratiche»: the practices in progress, each opening its page. */
export function PracticesScreen({ me }: { me: Me }) {
  const query = useSummary(me);
  const s = query.data;
  return (
    <>
      <header className="ma-panel-head">
        <Link to="/tg" className="ma-iconbtn" aria-label="Torna a Oggi">
          <BackIcon />
        </Link>
        <h1>Le mie pratiche</h1>
        <span style={{ width: 44 }} aria-hidden="true" />
      </header>
      {query.isError && <Problem error={query.error} />}
      {s && (
        <section className="ma-list" aria-label="Pratiche in corso">
          {s.practices.map((p) => (
            <Link key={p.id} to={`/tg/pratiche/${p.id}`} className="ma-row">
              <FolderIcon size={20} />
              <span className="ma-row-title">{p.name}</span>
              <span className="ma-row-when">
                {p.documents.expected > 0
                  ? `${p.documents.confirmed}/${p.documents.expected} doc.`
                  : STATE_LABELS[p.status].toLowerCase()}
              </span>
            </Link>
          ))}
          {s.practices.length === 0 && (
            <p className="ma-muted">Nessuna pratica in corso: creane una con «Nuova pratica».</p>
          )}
        </section>
      )}
    </>
  );
}

/** «Agenda»: the week, the documents, what is to do. */
export function AgendaScreen({ me, openSheet }: { me: Me; openSheet: (i: SheetIntent) => void }) {
  const query = useSummary(me);
  const s = query.data;
  const today = new Date();
  const week = (s?.deadlines ?? []).filter(
    (d) => d.certainty !== 'INFORMATIONAL' && d.daysLeft <= 7,
  );
  const firstRequest = s?.requests[0];
  const percent = s?.documents.percent ?? null;

  return (
    <>
      <header className="ma-panel-head">
        <Link to="/tg" className="ma-iconbtn" aria-label="Torna a Oggi">
          <BackIcon />
        </Link>
        <h1>
          {monthName(today)} <span className="ma-muted">{today.getFullYear()}</span>
        </h1>
        <span className="ma-head-spacer" aria-hidden="true" />
      </header>
      <Week summary={s} today={today} />

      {query.isError && <Problem error={query.error} />}

      {s && (
        <>
          <div className="ma-bar">
            <span className="ma-bar-label">Documenti</span>
            <span className="ma-bar-track" aria-hidden="true">
              <span style={{ width: `${percent ?? 0}%` }} />
            </span>
            <strong className="ma-bar-value">{percent === null ? '—' : `${percent}%`}</strong>
          </div>

          <section className="ma-week-summary">
            <h2>Questa settimana</h2>
            <p className="ma-big">
              <span>
                <CalendarIcon size={24} />
                {plural(week.length, 'scadenza', 'scadenze')}
              </span>
              <span>
                <FolderIcon size={24} />
                {plural(s.practices.length, 'pratica', 'pratiche')}
              </span>
            </p>
            {firstRequest && (
              <Link to={`/tg/pratiche/${firstRequest.practiceId}`} className="ma-outline">
                <ClockIcon size={16} />
                {firstRequest.label ?? 'Documento richiesto'}
                {firstRequest.dueDate && (
                  <span className="ma-muted">entro il {shortDate(firstRequest.dueDate)}</span>
                )}
              </Link>
            )}
            {s.practices[0] && (
              <Link to={`/tg/pratiche/${s.practices[0].id}`} className="ma-outline">
                <ArrowIcon size={16} />
                {s.practices[0].name}
                <span className="ma-muted">
                  {STATE_LABELS[s.practices[0].status].toLowerCase()}
                </span>
              </Link>
            )}
          </section>

          <section className="ma-list" aria-labelledby="ma-todo">
            <div className="ma-list-head">
              <h2 id="ma-todo">Da fare</h2>
              <span className="ma-muted">
                {s.requests.length + s.toConfirm.length + s.deadlines.length}
              </span>
            </div>
            {s.requests.map((r) => (
              <button
                key={r.id}
                type="button"
                className="ma-row"
                onClick={() =>
                  openSheet({ kind: 'upload', practiceId: r.practiceId, requestId: r.id })
                }
              >
                <span className="ma-tile small">
                  <UploadIcon size={17} />
                </span>
                <span className="ma-row-title">Manda: {r.label ?? r.message}</span>
                <span className="ma-row-when">
                  {r.dueDate ? `entro ${shortDate(r.dueDate)}` : r.practiceName}
                </span>
              </button>
            ))}
            {s.toConfirm.map((a) => (
              <Link key={a.attachmentId} to={`/tg/pratiche/${a.practiceId}`} className="ma-row">
                <span className="ma-tile small">
                  <DocIcon size={17} />
                </span>
                <span className="ma-row-title">Controlla {a.fileName}</span>
                <span className="ma-row-when">da verificare</span>
              </Link>
            ))}
            {s.deadlines.map((d) => (
              <div key={d.id} className="ma-row">
                <span className="ma-tile small">
                  <CalendarIcon size={17} />
                </span>
                <span className="ma-row-title">
                  {d.title}
                  {d.certainty === 'TO_VERIFY' && (
                    <small className="ma-row-sub">da verificare</small>
                  )}
                  {d.certainty === 'INFORMATIONAL' && (
                    <small className="ma-row-sub">informativa</small>
                  )}
                </span>
                <span className="ma-row-when">{deadlineWhen(d.daysLeft)}</span>
              </div>
            ))}
            {s.requests.length + s.toConfirm.length + s.deadlines.length === 0 && (
              <p className="ma-muted">Niente da fare: tutto in ordine.</p>
            )}
          </section>

          {s.practices.length > 0 && (
            <section className="ma-list" aria-labelledby="ma-practices">
              <div className="ma-list-head">
                <h2 id="ma-practices">Pratiche in corso</h2>
              </div>
              {s.practices.map((p) => (
                <Link key={p.id} to={`/tg/pratiche/${p.id}`} className="ma-row">
                  <span className="ma-tile small">
                    <FolderIcon size={17} />
                  </span>
                  <span className="ma-row-title">{p.name}</span>
                  <span className="ma-row-when">
                    {p.documents.expected > 0
                      ? `${p.documents.confirmed}/${p.documents.expected} doc.`
                      : STATE_LABELS[p.status].toLowerCase()}
                  </span>
                </Link>
              ))}
            </section>
          )}
        </>
      )}

      <button
        type="button"
        className="ma-fab round"
        aria-label="Nuova azione"
        onClick={() => openSheet({ kind: 'menu' })}
      >
        <PlusIcon size={24} />
      </button>
    </>
  );
}

const DOC_STATES: Record<DocumentChecklist['items'][number]['state'], string> = {
  valid: 'confermato',
  to_verify: 'da verificare',
  missing: 'manca',
  rejected: 'da rifare',
};

/** «Pratica»: its documents, what is asked for, the latest steps. */
export function PracticeScreen({ me, openSheet }: { me: Me; openSheet: (i: SheetIntent) => void }) {
  const { id = '' } = useParams();
  const { api } = useSession();
  const practice = useQuery({
    queryKey: ['practice', id],
    queryFn: () => api<PracticeDetail>(`/practices/${id}`),
  });
  const checklist = useQuery({
    queryKey: ['checklist', id],
    queryFn: () => api<DocumentChecklist>(`/practices/${id}/checklist`),
  });
  const requests = useQuery({
    queryKey: ['document-requests', id],
    queryFn: () => api<DocumentRequest[]>(`/practices/${id}/document-requests`),
  });
  const summary = useSummary(me);
  const p = practice.data;
  const items = checklist.data?.items ?? [];
  const open = (requests.data ?? []).filter((r) => r.status === 'OPEN');
  const steps = (summary.data?.feed ?? []).filter((f) => f.practiceId === id);
  const done = items.filter((i) => i.state === 'valid').length;
  const closed = p ? isClosed(p.status) : false;
  const sends = allows(me, 'attachment.create');

  return (
    <>
      <header className="ma-head">
        <Link to="/tg/pratiche" className="ma-iconbtn" aria-label="Indietro">
          <BackIcon />
        </Link>
        <span className="ma-muted ma-kind">
          {p ? (KIND_LABELS[p.kind] ?? 'Pratica') : 'Pratica'}
        </span>
      </header>
      {practice.isError && <Problem error={practice.error} />}
      {p && (
        <section className="ma-title">
          <h1>{p.name}</h1>
          <div className="ma-tags">
            <span className="ma-tag">{STATE_LABELS[p.status]}</span>
          </div>
        </section>
      )}

      {items.length > 0 && (
        <section className="ma-card" aria-labelledby="ma-docs">
          <div className="ma-list-head">
            <h2 id="ma-docs">Documenti</h2>
            <span className="ma-muted">
              <strong className="ma-strong">{done}</strong> su {items.length}
            </span>
          </div>
          <div className="ma-segments" aria-hidden="true">
            {items.map((i) => (
              <span key={i.key} className={i.state} />
            ))}
          </div>
          <ul className="ma-docs">
            {items.map((i) => (
              <li key={i.key}>
                <span className={`ma-check ${i.state}`} aria-hidden="true">
                  {i.state === 'valid' && <CheckIcon size={14} />}
                </span>
                <span>{i.label}</span>
                <span className={`ma-state ${i.state}`}>{DOC_STATES[i.state]}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* A4-1: the file goes only from who may attach it. */}
      {open.map((r) => (
        <section key={r.id} className="ma-request" aria-label="Documento richiesto">
          <p className="ma-request-head">
            <ClockIcon size={16} />
            {r.expectedLabel ?? 'Documento richiesto'}
            {r.dueDate && ` · entro il ${shortDate(r.dueDate)}`}
          </p>
          <p>{r.message}</p>
          {sends && (
            <button
              type="button"
              className="ma-primary"
              onClick={() => openSheet({ kind: 'upload', practiceId: id, requestId: r.id })}
            >
              <UploadIcon size={18} />
              Manda il documento
            </button>
          )}
        </section>
      ))}

      {sends && p && !closed && open.length === 0 && (
        <button
          type="button"
          className="ma-primary"
          onClick={() => openSheet({ kind: 'upload', practiceId: id })}
        >
          <UploadIcon size={18} />
          Aggiungi un documento
        </button>
      )}

      {steps.length > 0 && (
        <section className="ma-steps" aria-labelledby="ma-steps">
          <h2 id="ma-steps">Ultimi passi</h2>
          <ol>
            {steps.map((f, i) => {
              const line = describeFeed(f);
              return (
                <li key={`${f.at}-${i}`}>
                  <span className="ma-strong">{line.title}</span> {line.text}
                  <time dateTime={f.at}>{shortDate(f.at.slice(0, 10))}</time>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </>
  );
}
