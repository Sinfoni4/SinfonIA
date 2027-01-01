import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, useParams } from 'react-router';

import { describeError } from '../api/client';
import { VERIFICATION_LABELS } from '../api/documents';
import { formatDateTime } from '../api/organization';
import {
  ACCESS_REFRESH_MS,
  ACCESS_STATUS_LABELS,
  choiceText,
  DEFAULT_ACCESS_HOURS,
  hoursText,
  MAX_ACCESS_HOURS,
  partsText,
  type ConsoleAccesses,
  type PartReading,
  type PlatformAccess,
  type ReadDocument,
  type ReadPage,
  type ReadPractice,
  type ReadPracticeRow,
} from '../api/platform-access';
import { formatDate, formatSize, STATE_LABELS, type PracticeState } from '../api/practices';
import { useSession } from '../session/session';

import { ConfirmationCode, useConfirmationCode } from './platform-confirmation';

import type { DocumentVerification } from '../api/documents';
import type { Verification } from '../api/platform';

import { useMutation } from '@/hooks/use-mutation';

const OPEN_KEY = ['platform', 'access'];

function useOpenAccesses() {
  const { api } = useSession();
  return useQuery({
    queryKey: OPEN_KEY,
    queryFn: () => api<PlatformAccess[]>('/platform/access'),
    refetchInterval: ACCESS_REFRESH_MS,
    retry: false,
  });
}

function useEndAccess() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/platform/access/${id}/end`, { method: 'POST', body: {} }),
    onSettled: async (_data, _error, id) => {
      queryClient.removeQueries({ queryKey: ['platform-reading', id] });
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
  });
}

/** A3-4: always on the screen of the console while a company lets it read. */
export function ConsoleAccessNotice() {
  const open = useOpenAccesses();
  const end = useEndAccess();
  if (!open.data || open.data.length === 0) return null;
  return (
    <section className="access-notice" aria-label="Accessi aperti">
      {open.data.map((a) => (
        <p key={a.id}>
          <span>
            Sola lettura di <strong>{a.organization.name}</strong> fino al{' '}
            {formatDateTime(a.validUntil!)}: {partsText(a.grantedParts)}. L’azienda vede ogni
            lettura.
          </span>{' '}
          <Link to={`/piattaforma/accessi/${a.id}`}>Consulta</Link>{' '}
          <button
            type="button"
            className="link"
            disabled={end.isPending}
            onClick={() => end.mutate(a.id)}
          >
            Chiudi l’accesso
          </button>
        </p>
      ))}
      {end.isError && (
        <p className="error" role="alert">
          {describeError(end.error)}
        </p>
      )}
    </section>
  );
}

/** On the page of an organization: ask to read it, and how one's own requests went. */
export function RequestAccessCard({ orgId }: { orgId: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const confirm = useConfirmationCode();
  const end = useEndAccess();
  const [asking, setAsking] = useState(false);
  const [parts, setParts] = useState<string[]>([]);
  const [hours, setHours] = useState(DEFAULT_ACCESS_HOURS);
  const [reason, setReason] = useState('');
  const query = useQuery({
    queryKey: ['platform', 'organization', orgId, 'access'],
    queryFn: () => api<ConsoleAccesses>(`/platform/organizations/${orgId}/access`),
    refetchInterval: ACCESS_REFRESH_MS,
    retry: false,
  });
  const ask = useMutation({
    mutationFn: (verification: Verification) =>
      api(`/platform/organizations/${orgId}/access`, {
        method: 'POST',
        body: { parts, hours, reason: reason.trim(), verification },
      }),
    onSuccess: async () => {
      setAsking(false);
      setParts([]);
      setReason('');
      await queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onSettled: () => confirm.reset(),
  });
  if (!query.data) return null;
  const { items } = query.data;
  const current = items.find((a) => a.status === 'PENDING' || a.status === 'ACTIVE');
  return (
    <section className="card form" aria-labelledby="access-title">
      <h2 id="access-title">Consultare i dati</h2>
      <p className="muted">
        La console non mostra i dati dell’azienda. Per vederli serve il consenso di un suo
        amministratore: sola lettura, per le parti e le ore che decide, senza aprire file.
      </p>
      {current?.status === 'PENDING' && (
        <p className="notice" role="status">
          Richiesta inviata il {formatDateTime(current.createdAt)}: in attesa di risposta fino al{' '}
          {formatDateTime(current.answerBy)}.
        </p>
      )}
      {current?.status === 'ACTIVE' && (
        <p className="notice" role="status">
          Accesso aperto fino al {formatDateTime(current.validUntil!)}.{' '}
          <Link to={`/piattaforma/accessi/${current.id}`}>Consulta</Link>
        </p>
      )}
      {current && (
        <button
          type="button"
          className="secondary"
          disabled={end.isPending}
          onClick={() => end.mutate(current.id)}
        >
          {current.status === 'PENDING' ? 'Ritira la richiesta' : 'Chiudi l’accesso'}
        </button>
      )}
      {!current && !asking && (
        <button type="button" className="secondary" onClick={() => setAsking(true)}>
          Chiedi l’accesso…
        </button>
      )}
      {!current && asking && (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (confirm.verification) ask.mutate(confirm.verification);
          }}
        >
          <fieldset className="plain-fieldset">
            <legend>Che cosa serve vedere</legend>
            {query.data.parts.map((p) => (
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
          <label htmlFor="access-hours">Per quanto</label>
          <select
            id="access-hours"
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            {Array.from({ length: MAX_ACCESS_HOURS }, (_, i) => i + 1).map((h) => (
              <option key={h} value={h}>
                {hoursText(h)}
              </option>
            ))}
          </select>
          <label htmlFor="access-reason">Motivo (lo legge l’azienda)</label>
          <input
            id="access-reason"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <ConfirmationCode confirm={confirm} idPrefix="access" />
          <span className="actions">
            <button
              type="submit"
              disabled={
                parts.length === 0 ||
                reason.trim().length < 5 ||
                !confirm.verification ||
                ask.isPending
              }
            >
              Invia la richiesta
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                setAsking(false);
                confirm.reset();
                ask.reset();
              }}
            >
              Annulla
            </button>
          </span>
        </form>
      )}
      {(ask.error ?? end.error) && (
        <p className="error" role="alert">
          {describeError(ask.error ?? end.error)}
        </p>
      )}
      {items.some((a) => a !== current) && (
        <>
          <h3>Le mie richieste precedenti</h3>
          <ul className="plain">
            {items
              .filter((a) => a !== current)
              .map((a) => (
                <li key={a.id}>
                  {formatDateTime(a.createdAt)}: {ACCESS_STATUS_LABELS[a.status].toLowerCase()}{' '}
                  <span className="muted">{a.reason}</span>
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  );
}

// --- reading --------------------------------------------------------------------------------------

/** What is read of an access: asked once for each opening, since every time is one line for the company. */
function useReading<T>(accessId: string, path: string) {
  const { api } = useSession();
  return useQuery({
    queryKey: ['platform-reading', accessId, path],
    queryFn: () => api<T>(`/platform/access/${accessId}/${path}`),
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
}

/** The part shown, and the object opened in it. */
function partPage(accessId: string, part: string, objectId: string | undefined): ReactNode {
  if (part === 'practices') {
    return objectId ? (
      <PracticePart key={objectId} accessId={accessId} practiceId={objectId} />
    ) : (
      <PracticesPart accessId={accessId} />
    );
  }
  if (part === 'documents') return <DocumentsPart accessId={accessId} />;
  return (
    <ModulePart key={`${part}/${objectId}`} accessId={accessId} part={part} objectId={objectId} />
  );
}

/** The data stays on the screen only while the access is open. */
export function ConsoleAccessPage() {
  const { accessId = '', part, objectId } = useParams();
  const open = useOpenAccesses();
  const access = open.data?.find((a) => a.id === accessId);
  if (open.isPending) return <p className="muted">Caricamento…</p>;
  if (!access) {
    return (
      <>
        <h1>Accesso non aperto</h1>
        <p>
          È scaduto, è stato chiuso o non è mai stato concesso. Per consultare i dati serve una
          nuova richiesta dalla pagina dell’organizzazione.
        </p>
        <p>
          <Link to="/piattaforma">← Organizzazioni</Link>
        </p>
      </>
    );
  }
  const current = access.grantedParts.find((p) => p.id === part) ?? access.grantedParts[0];
  return (
    <>
      <p>
        <Link to={`/piattaforma/organizzazioni/${access.organization.id}`}>
          ← {access.organization.name}
        </Link>
      </p>
      <h1>{access.organization.name}: sola lettura</h1>
      <nav className="tabs" aria-label="Parti concesse">
        {access.grantedParts.map((p) => (
          <NavLink
            key={p.id}
            to={`/piattaforma/accessi/${access.id}/${p.id}`}
            className={`link ${p.id === current.id ? 'active' : ''}`}
          >
            {p.label}
          </NavLink>
        ))}
      </nav>
      {partPage(access.id, current.id, current.id === part ? objectId : undefined)}
    </>
  );
}

function Failure({ error }: { error: unknown }) {
  return error ? (
    <p className="error" role="alert">
      {describeError(error)}
    </p>
  ) : null;
}

function Pages({
  data,
  onPage,
}: {
  data: { page: number; totalPages: number; total: number };
  onPage: (page: number) => void;
}) {
  if (data.totalPages <= 1) return <p className="muted">In tutto: {data.total}</p>;
  return (
    <p className="actions">
      <button
        type="button"
        className="secondary"
        disabled={data.page <= 1}
        onClick={() => onPage(data.page - 1)}
      >
        Precedente
      </button>
      <span className="muted">
        Pagina {data.page} di {data.totalPages}
      </span>
      <button
        type="button"
        className="secondary"
        disabled={data.page >= data.totalPages}
        onClick={() => onPage(data.page + 1)}
      >
        Successiva
      </button>
    </p>
  );
}

const stateOf = (status: string) => STATE_LABELS[status as PracticeState] ?? status;

function PracticesPart({ accessId }: { accessId: string }) {
  const [page, setPage] = useState(1);
  const [written, setWritten] = useState('');
  const [search, setSearch] = useState('');
  const query = useReading<ReadPage<ReadPracticeRow>>(
    accessId,
    `practices?${new URLSearchParams({ page: String(page), ...(search ? { search } : {}) })}`,
  );
  return (
    <section aria-label="Pratiche">
      <form
        className="filters"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setPage(1);
          setSearch(written.trim());
        }}
      >
        <label>
          Cerca per nome
          <input value={written} maxLength={200} onChange={(e) => setWritten(e.target.value)} />
        </label>
        <button type="submit" className="secondary">
          Cerca
        </button>
      </form>
      <Failure error={query.error} />
      {query.data && (
        <>
          <ul className="plain">
            {query.data.items.map((p) => (
              <li key={p.id} className="card">
                <Link to={`/piattaforma/accessi/${accessId}/practices/${p.id}`}>{p.name}</Link>{' '}
                <span className="state">{stateOf(p.status)}</span>
                <div className="muted">
                  {p.typeLabel}, aperta il {formatDate(p.createdAt)}
                  {p.waitingOnCompany ? ', in attesa dell’azienda' : ''}
                </div>
              </li>
            ))}
          </ul>
          {query.data.items.length === 0 && <p>Nessuna pratica.</p>}
          <Pages data={query.data} onPage={setPage} />
        </>
      )}
    </section>
  );
}

const CHECKLIST_LABELS: Record<string, string> = {
  missing: 'mancante',
  to_verify: 'da verificare',
  valid: 'valido',
  rejected: 'rifiutato',
};

const valueText = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : JSON.stringify(v);

function PracticePart({ accessId, practiceId }: { accessId: string; practiceId: string }) {
  const query = useReading<ReadPractice>(accessId, `practices/${practiceId}`);
  const p = query.data;
  return (
    <section aria-label="Pratica">
      <p>
        <Link to={`/piattaforma/accessi/${accessId}/practices`}>← Pratiche</Link>
      </p>
      <Failure error={query.error} />
      {p && (
        <>
          <h2>{p.name}</h2>
          <dl className="facts card">
            <dt>Tipo</dt>
            <dd>{p.typeLabel}</dd>
            <dt>Stato</dt>
            <dd>
              {stateOf(p.status)}
              {p.subState ? ` · ${p.subState}` : ''}
              {p.waitingOnCompany ? ' · in attesa dell’azienda' : ''}
            </dd>
            <dt>Aperta il</dt>
            <dd>{formatDateTime(p.createdAt)}</dd>
            <dt>Ultima modifica</dt>
            <dd>{formatDateTime(p.updatedAt)}</dd>
            {p.cancelReason && (
              <>
                <dt>Annullata perché</dt>
                <dd>{p.cancelReason}</dd>
              </>
            )}
            {p.fields.map((f) => (
              <FieldRow key={f.label} label={f.label} value={valueText(f.value)} />
            ))}
          </dl>
          <section className="card" aria-labelledby="read-attachments">
            <h3 id="read-attachments">Documenti</h3>
            {p.attachments.length === 0 && <p className="muted">Nessun documento.</p>}
            <ul className="plain">
              {p.attachments.map((a) => (
                <li key={a.id}>
                  {a.fileName}{' '}
                  <span className="muted">
                    {formatSize(a.fileSize)}, {formatDate(a.createdAt)}
                    {a.rejectedAt ? ', rifiutato' : a.validatedAt ? ', verificato' : ''}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          {p.checklist.length > 0 && (
            <section className="card" aria-labelledby="read-checklist">
              <h3 id="read-checklist">Documenti attesi</h3>
              <ul className="plain">
                {p.checklist.map((i) => (
                  <li key={i.key}>
                    {i.label}: {CHECKLIST_LABELS[i.state] ?? i.state}
                    {i.required ? '' : ' (facoltativo)'}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </section>
  );
}

function FieldRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

function DocumentsPart({ accessId }: { accessId: string }) {
  const [page, setPage] = useState(1);
  const query = useReading<ReadPage<ReadDocument>>(accessId, `documents?page=${page}`);
  return (
    <section aria-label="Archivio">
      <p className="muted">
        Solo l’elenco: i file non si aprono, e i documenti riservati agli amministratori non ci
        sono.
      </p>
      <Failure error={query.error} />
      {query.data && (
        <>
          <ul className="plain">
            {query.data.items.map((d) => (
              <li key={d.id} className="card">
                <strong>{d.title}</strong>{' '}
                <span className="state">
                  {VERIFICATION_LABELS[d.verification as DocumentVerification] ?? d.verification}
                </span>
                <div className="muted">
                  {d.categoryLabel}
                  {d.expiresOn ? `, scade il ${formatDate(d.expiresOn)}` : ''}
                  {d.practice ? `, pratica «${d.practice}»` : ''}
                  {d.file ? `, ${d.file.fileName} (${formatSize(d.file.fileSize)})` : ''}
                </div>
              </li>
            ))}
          </ul>
          {query.data.items.length === 0 && <p>Nessun documento.</p>}
          <Pages data={query.data} onPage={setPage} />
        </>
      )}
    </section>
  );
}

/** A3-4b: a module or a register, as the server tells it. */
function ModulePart({
  accessId,
  part,
  objectId,
}: {
  accessId: string;
  part: string;
  objectId: string | undefined;
}) {
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const query = useReading<PartReading>(
    accessId,
    `parts/${part.replace(':', '-')}${objectId ? `/${objectId}` : ''}?${new URLSearchParams(
      objectId ? {} : { page: String(page), ...chosen },
    )}`,
  );
  const { data } = query;
  const choice = data?.choice;
  return (
    <>
      {objectId && (
        <p>
          <Link to={`/piattaforma/accessi/${accessId}/${part}`}>← Elenco</Link>
        </p>
      )}
      {query.isPending && <p className="muted">Caricamento…</p>}
      <Failure error={query.error} />
      {data?.title && <h2>{data.title}</h2>}
      {choice && (
        <div className="filters">
          <label>
            {choice.label}
            <select
              value={choice.value}
              onChange={(e) => setChosen({ [choice.key]: e.target.value })}
            >
              {[...new Set([choice.value, ...choice.options])].map((o) => (
                <option key={o} value={o}>
                  {choiceText(o)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {data?.sections.map((s) => (
        <section key={s.title} aria-label={s.title}>
          <h3>{s.title.replace(/\d{4}-Q\d/, choiceText)}</h3>
          {s.facts && (
            <dl className="facts card">
              {s.facts.map((f) => (
                <FieldRow key={f.label} label={f.label} value={f.value} />
              ))}
            </dl>
          )}
          {s.rows?.length === 0 && <p className="muted">Nessuna voce.</p>}
          {s.rows && s.columns && s.rows.length > 0 && (
            <div className="w-full overflow-x-auto" data-slot="table-container">
              <table className="list cards">
                <thead>
                  <tr>
                    {s.columns.map((c) => (
                      <th key={c} scope="col">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((row, i) => (
                    <tr key={row.id ?? i}>
                      {row.cells.map((cell, n) => (
                        <td key={s.columns![n]} data-label={s.columns![n]}>
                          {n === 0 && row.id ? (
                            <Link to={`/piattaforma/accessi/${accessId}/${part}/${row.id}`}>
                              {cell || 'Apri'}
                            </Link>
                          ) : (
                            cell || null
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
      {data?.page && data.totalPages && data.totalPages > 1 && (
        <Pages data={{ page: data.page, totalPages: data.totalPages, total: 0 }} onPage={setPage} />
      )}
    </>
  );
}
