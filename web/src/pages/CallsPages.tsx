import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import {
  describeCallError,
  draftInputOf,
  euro,
  REQUIREMENT_LABELS,
  type CallDraftInput,
  type CallFacts,
  type CallSector,
  type CallVersion,
  type CompanyCall,
  type OwnedCall,
  type OwnedCallSummary,
} from '../api/calls';
import { allowsAll, type Me } from '../api/client';
import { italianDate } from '../api/land';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import { ApplicationsList, PrepareButton, useApplications } from './GrantApplicationPages';
import { ConditionEditor } from './PacRulesPage';

import type { ReceivedGrant } from '../api/delegations';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7A-1 (AGR-11): the calls for grants. A company sees those for its sector (of the platform,
 * of its networks and of the CAAs it delegated), with an indicative compatibility that a person
 * always checks, and follows the ones it is interested in. A network, a CAA and the console write
 * and publish their calls, always with the official source.
 */

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeCallError(error)}
    </p>
  );
}

const DISCLAIMER =
  'La compatibilità è solo un’indicazione calcolata sui dati dell’azienda: non è una dichiarazione di ammissibilità. Verifica sempre il testo ufficiale del bando, e fatti seguire da un operatore. SinfonIA non invia domande.';

function compatibilityBadge(c: CompanyCall['compatibility']) {
  const tone = c.outcome === 'COMPATIBLE' ? '' : 'warn';
  return <span className={`badge ${tone}`}>{c.label}</span>;
}

function Amounts({ v }: { v: CallVersion }) {
  return (
    <p className="muted">
      {v.funder && `${v.funder} · `}
      {v.regionLabel} · {v.sectorLabels.join(', ')}
      {v.opensOn && ` · apre il ${italianDate(v.opensOn)}`}
      {v.closesOn && ` · chiude il ${italianDate(v.closesOn)}`}
      {v.totalBudget && ` · dotazione ${euro(v.totalBudget)}`}
      {v.ratePercent && ` · contributo ${v.ratePercent.replace('.', ',')}%`}
      {v.maxGrant && ` · fino a ${euro(v.maxGrant)}`}
    </p>
  );
}

function CallBody({ v }: { v: CallVersion }) {
  return (
    <>
      {v.summary && <p>{v.summary}</p>}
      {v.expenseCategories.length > 0 && (
        <p>
          <strong>Spese ammissibili:</strong> {v.expenseCategories.map((c) => c.label).join(', ')}
        </p>
      )}
      {v.documents.length > 0 && (
        <p>
          <strong>Documenti richiesti:</strong>{' '}
          {v.documents.map((d) => (d.required ? d.label : `${d.label} (facoltativo)`)).join(', ')}
        </p>
      )}
      {v.sourceUrl && (
        <p>
          Fonte ufficiale:{' '}
          <a href={v.sourceUrl} target="_blank" rel="noreferrer noopener">
            {v.sourceUrl}
          </a>
        </p>
      )}
    </>
  );
}

function CompanyCallCard({ call, actions }: { call: CompanyCall; actions?: React.ReactNode }) {
  const v = call.version;
  return (
    <li className="card">
      <p>
        <strong>{v.title}</strong> {compatibilityBadge(call.compatibility)}{' '}
        {call.closed && <span className="badge warn">Chiuso</span>}
        {call.followed && <span className="badge">Lo segui</span>}
      </p>
      <p className="muted">
        Pubblicato da {call.publisher} · versione {v.version}
        {call.daysLeft !== null && !call.closed && ` · ${call.daysLeft} giorni alla chiusura`}
      </p>
      <Amounts v={v} />
      <details>
        <summary>Dettagli e requisiti</summary>
        <CallBody v={v} />
        <ul>
          {call.compatibility.requirements.map((r) => (
            <li key={r.id}>
              {r.text}: <strong>{REQUIREMENT_LABELS[r.result]}</strong>{' '}
              <span className="muted">({r.reason})</span>
            </li>
          ))}
        </ul>
        {v.state === 'WITHDRAWN' && v.withdrawReason && (
          <p className="muted">Ritirato: {v.withdrawReason}</p>
        )}
      </details>
      {actions}
    </li>
  );
}

// --- the company ------------------------------------------------------------------------------------

export function CallsPage({ me }: { me: Me }) {
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const canFollow = allowsAll(me, 'grants.manage');
  const calls = useQuery({ queryKey: ['calls'], queryFn: () => api<CompanyCall[]>('/calls') });
  const [error, setError] = useState<unknown>(null);
  const follow = useMutation({
    mutationFn: ({ callId, on }: { callId: string; on: boolean }) =>
      api(`/calls/${callId}/follow`, on ? { method: 'POST', body: {} } : { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['calls'] }),
  });
  const source = async (callId: string) => {
    setError(null);
    try {
      const { blob, fileName } = await download(`/calls/${callId}/source`);
      saveBlob(blob, fileName);
    } catch (err: unknown) {
      setError(err);
    }
  };
  const rows = calls.data ?? [];
  // Fase 7A-2a: the applications of the company, and «Prepara la domanda» on the followed calls.
  const applications = useApplications('/grant-applications', calls.isSuccess);
  const applicationRows = applications.data ?? [];
  return (
    <>
      <h1>Bandi e contributi</h1>
      <p className="notice" role="note">
        {DISCLAIMER}
      </p>
      {calls.isError && <Problem error={calls.error} />}
      {follow.isError && <Problem error={follow.error} />}
      {error !== null && <Problem error={error} />}
      <ApplicationsList rows={applicationRows} linkBase="/bandi/domande" />
      {applicationRows.length > 0 && <h2>Bandi</h2>}
      {calls.isSuccess && rows.length === 0 && (
        <p className="muted">Nessun bando aperto per l’azienda in questo momento.</p>
      )}
      <ul className="list cards">
        {rows.map((c) => (
          <CompanyCallCard
            key={c.callId}
            call={c}
            actions={
              <div className="actions">
                {c.version.source && (
                  <button type="button" className="secondary" onClick={() => void source(c.callId)}>
                    Scarica il bando (PDF)
                  </button>
                )}
                {canFollow && !c.followed && !c.closed && (
                  <button
                    type="button"
                    disabled={follow.isPending}
                    onClick={() => follow.mutate({ callId: c.callId, on: true })}
                  >
                    Mi interessa
                  </button>
                )}
                {canFollow && c.followed && applications.isSuccess && (
                  <PrepareButton
                    callId={c.callId}
                    apiBase="/grant-applications"
                    linkBase="/bandi/domande"
                    applications={applicationRows}
                  />
                )}
                {canFollow && c.followed && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={follow.isPending}
                    onClick={() => follow.mutate({ callId: c.callId, on: false })}
                  >
                    Non mi interessa più
                  </button>
                )}
              </div>
            }
          />
        ))}
      </ul>
      {rows.some((c) => c.followed) && (
        <p className="muted">
          La chiusura dei bandi che segui è tra le <Link to="/scadenze">scadenze</Link>, da
          verificare sul documento ufficiale.
        </p>
      )}
    </>
  );
}

// --- through a delegation ---------------------------------------------------------------------------

export function DelegatedCallsPage() {
  const { grantId = '' } = useParams();
  const { api } = useSession();
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const grant = grants.data?.find((g) => g.id === grantId);
  const calls = useQuery({
    queryKey: ['grants', grantId, 'calls'],
    queryFn: () => api<CompanyCall[]>(`/grants/${grantId}/calls`),
    retry: false,
  });
  // Fase 7A-2a: the applications, only with the scope «bandi» (the profile alone does not cover them).
  const apiBase = `/grants/${grantId}/grant-applications`;
  const linkBase = `/deleghe/${grantId}/domande`;
  const applications = useApplications(apiBase, Boolean(grant?.calls));
  const applicationRows = applications.data ?? [];
  const canPrepare = Boolean(grant?.calls && grant.operations.includes('UPDATE'));
  return (
    <>
      <p>
        <Link to="/deleghe">← Deleghe</Link>
      </p>
      <h1>Bandi{grant ? ` per ${grant.grantor.name}` : ''}</h1>
      <p className="notice" role="note">
        {DISCLAIMER}
      </p>
      {calls.isError && <Problem error={calls.error} />}
      {calls.isSuccess && calls.data.length === 0 && (
        <p className="muted">Nessun bando aperto per questa azienda.</p>
      )}
      <ApplicationsList rows={applicationRows} linkBase={linkBase} />
      {applicationRows.length > 0 && <h2>Bandi</h2>}
      <ul className="list cards">
        {(calls.data ?? []).map((c) => (
          <CompanyCallCard
            key={c.callId}
            call={c}
            actions={
              canPrepare && c.followed && applications.isSuccess ? (
                <div className="actions">
                  <PrepareButton
                    callId={c.callId}
                    apiBase={apiBase}
                    linkBase={linkBase}
                    applications={applicationRows}
                  />
                </div>
              ) : undefined
            }
          />
        ))}
      </ul>
    </>
  );
}

// --- who publishes: a network, a CAA or the console --------------------------------------------------

export type PublisherProps = {
  /** Where the pages are: «/bandi-pubblicati» or «/piattaforma/bandi». */
  base: string;
  /** Where the API is: «/managed-calls» or «/platform/calls». */
  apiPrefix: string;
  platform: boolean;
};

function stateBadge(v: CallVersion) {
  return <span className={`badge ${v.state === 'PUBLISHED' ? '' : 'warn'}`}>{v.stateLabel}</span>;
}

export function ManagedCallsPage({ base, apiPrefix, platform }: PublisherProps) {
  const { api } = useSession();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const calls = useQuery({
    queryKey: ['managed-calls', apiPrefix],
    queryFn: () => api<OwnedCallSummary[]>(apiPrefix),
  });
  const create = useMutation({
    mutationFn: () =>
      api<{ callId: string }>(apiPrefix, { method: 'POST', body: { title, sectors: [] } }),
    onSuccess: (r) => navigate(`${base}/${r.callId}`),
  });
  const rows = calls.data ?? [];
  return (
    <>
      <h1>{platform ? 'Bandi' : 'Bandi pubblicati'}</h1>
      <p className="muted">
        Ogni bando si scrive in bozza e si pubblica solo con la fonte ufficiale (indirizzo e
        documento PDF). Una versione pubblicata non cambia più: per correggerla se ne crea una
        nuova.{' '}
        {platform
          ? 'La pubblica una persona diversa da chi l’ha scritta; la console vede solo quante aziende lo seguono.'
          : 'Lo vedono le aziende aderenti o che vi hanno dato una delega; vedi quali lo seguono.'}{' '}
        Nessun bando viene importato o cercato in automatico.
      </p>
      {calls.isError && <Problem error={calls.error} />}
      {calls.isSuccess && rows.length === 0 && <p className="muted">Nessun bando ancora.</p>}
      <ul className="list cards">
        {rows.map((c) => (
          <li key={c.id} className="card">
            <p>
              <Link to={`${base}/${c.id}`}>
                <strong>{c.current.title}</strong>
              </Link>{' '}
              {stateBadge(c.current)} {c.draft && <span className="badge warn">Bozza aperta</span>}
            </p>
            <p className="muted">
              Versione {c.current.version}
              {c.current.closesOn && ` · chiude il ${italianDate(c.current.closesOn)}`} · lo seguono{' '}
              {c.followers} {c.followers === 1 ? 'azienda' : 'aziende'}
            </p>
          </li>
        ))}
      </ul>
      <form
        className="card form"
        aria-labelledby="call-new"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <h2 id="call-new">Nuovo bando</h2>
        <label htmlFor="call-new-title">Titolo</label>
        <input
          id="call-new-title"
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <button type="submit" disabled={!title.trim() || create.isPending}>
          Crea la bozza
        </button>
        {create.isError && <Problem error={create.error} />}
      </form>
    </>
  );
}

export function ManagedCallPage({ base, apiPrefix, platform }: PublisherProps) {
  const { callId = '' } = useParams();
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const key = ['managed-calls', apiPrefix, callId];
  const call = useQuery({ queryKey: key, queryFn: () => api<OwnedCall>(`${apiPrefix}/${callId}`) });
  const facts = useQuery({
    queryKey: ['managed-calls', apiPrefix, 'facts'],
    queryFn: () => api<CallFacts>(`${apiPrefix}/facts`),
    staleTime: Infinity,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['managed-calls', apiPrefix] });
  const draft = useMutation({
    mutationFn: () => api(`${apiPrefix}/${callId}/versions`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const [error, setError] = useState<unknown>(null);
  const source = async (versionId: string) => {
    setError(null);
    try {
      const { blob, fileName } = await download(`${apiPrefix}/versions/${versionId}/source`);
      saveBlob(blob, fileName);
    } catch (err: unknown) {
      setError(err);
    }
  };
  const versions = call.data?.versions ?? [];
  const open = versions.find((v) => v.state === 'DRAFT');
  const published = versions.find((v) => v.state === 'PUBLISHED');
  return (
    <>
      <p>
        <Link to={base}>← {platform ? 'Bandi' : 'Bandi pubblicati'}</Link>
      </p>
      <h1>{(published ?? versions[0])?.title ?? 'Bando'}</h1>
      {call.isError && <Problem error={call.error} />}
      {error !== null && <Problem error={error} />}
      {call.data && (
        <p className="muted">
          Lo seguono {call.data.followers} {call.data.followers === 1 ? 'azienda' : 'aziende'}
          {call.data.companies && call.data.companies.length > 0 && (
            <>: {call.data.companies.map((c) => `${c.name} (v${c.version})`).join(', ')}</>
          )}
        </p>
      )}
      {open && facts.data && (
        <CallEditor
          key={open.id}
          version={open}
          apiPrefix={apiPrefix}
          catalog={facts.data}
          onDone={refresh}
        />
      )}
      {call.isSuccess && !open && (
        <p>
          <button type="button" disabled={draft.isPending} onClick={() => draft.mutate()}>
            Nuova versione (correzione)
          </button>
          {draft.isError && <Problem error={draft.error} />}
        </p>
      )}
      <h2>Versioni</h2>
      <ul className="list cards">
        {versions
          .filter((v) => v.state !== 'DRAFT')
          .map((v) => (
            <li key={v.id} className="card">
              <p>
                <strong>Versione {v.version}</strong> {stateBadge(v)}
                {v.publishedAt && (
                  <span className="muted"> · pubblicata il {italianDate(v.publishedAt)}</span>
                )}
              </p>
              <Amounts v={v} />
              <details>
                <summary>Contenuto</summary>
                <CallBody v={v} />
                <ul>
                  {v.requirements.map((r) => (
                    <li key={r.id}>
                      {r.text}
                      {r.conditionText && <span className="muted"> — {r.conditionText}</span>}
                    </li>
                  ))}
                </ul>
                {v.source && (
                  <p>
                    <button type="button" className="secondary" onClick={() => void source(v.id)}>
                      Scarica {v.source.fileName}
                    </button>{' '}
                    <span className="muted">SHA-256 {v.source.sha256.slice(0, 16)}…</span>
                  </p>
                )}
                {v.withdrawReason && <p className="muted">Ritirato: {v.withdrawReason}</p>}
              </details>
              {v.state === 'PUBLISHED' && (
                <Withdraw apiPrefix={apiPrefix} versionId={v.id} onDone={refresh} />
              )}
            </li>
          ))}
      </ul>
    </>
  );
}

function Withdraw({
  apiPrefix,
  versionId,
  onDone,
}: {
  apiPrefix: string;
  versionId: string;
  onDone: () => unknown;
}) {
  const { api } = useSession();
  const [reason, setReason] = useState('');
  const withdraw = useMutation({
    mutationFn: () =>
      api(`${apiPrefix}/versions/${versionId}/withdraw`, { method: 'POST', body: { reason } }),
    onSuccess: onDone,
  });
  return (
    <details>
      <summary>Ritira il bando</summary>
      <label htmlFor={`withdraw-${versionId}`}>Motivo del ritiro</label>
      <input
        id={`withdraw-${versionId}`}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <button
        type="button"
        className="secondary"
        disabled={reason.trim().length < 3 || withdraw.isPending}
        onClick={() => withdraw.mutate()}
      >
        Ritira
      </button>
      {withdraw.isError && <Problem error={withdraw.error} />}
    </details>
  );
}

const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
const OPTIONAL = /\s*\(facoltativo\)$/i;

function CallEditor({
  version,
  apiPrefix,
  catalog,
  onDone,
}: {
  version: CallVersion;
  apiPrefix: string;
  catalog: CallFacts;
  onDone: () => unknown;
}) {
  const { api } = useSession();
  const [d, setD] = useState<CallDraftInput>(() => draftInputOf(version));
  const [expenses, setExpenses] = useState(() =>
    version.expenseCategories.map((c) => c.label).join('\n'),
  );
  const [docs, setDocs] = useState(() =>
    version.documents.map((x) => (x.required ? x.label : `${x.label} (facoltativo)`)).join('\n'),
  );
  const [saved, setSaved] = useState(false);
  const set = (patch: Partial<CallDraftInput>) => {
    setSaved(false);
    setD((prev) => ({ ...prev, ...patch }));
  };
  const body = (): CallDraftInput => ({
    ...d,
    expenseCategories: lines(expenses).map((label) => ({ label })),
    documents: lines(docs).map((l) => ({
      label: l.replace(OPTIONAL, ''),
      required: !OPTIONAL.test(l),
    })),
  });
  const save = useMutation({
    mutationFn: () =>
      api<CallVersion>(`${apiPrefix}/versions/${version.id}`, { method: 'PATCH', body: body() }),
    onSuccess: async () => {
      setSaved(true);
      await onDone();
    },
  });
  const upload = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      return api(`${apiPrefix}/versions/${version.id}/source`, { method: 'POST', form });
    },
    onSuccess: onDone,
  });
  const publish = useMutation({
    mutationFn: async () => {
      await api(`${apiPrefix}/versions/${version.id}`, { method: 'PATCH', body: body() });
      return api<{ notified: number }>(`${apiPrefix}/versions/${version.id}/publish`, {
        method: 'POST',
        body: {},
      });
    },
    onSuccess: onDone,
  });
  const sectors = Object.entries(catalog.sectors) as Array<[CallSector, string]>;
  const id = (name: string) => `call-${version.id}-${name}`;
  return (
    <form
      className="card form"
      aria-labelledby={id('title-h')}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 id={id('title-h')}>Bozza della versione {version.version}</h2>
      <label htmlFor={id('title')}>Titolo</label>
      <input
        id={id('title')}
        maxLength={200}
        value={d.title}
        onChange={(e) => set({ title: e.target.value })}
      />
      <label htmlFor={id('funder')}>Ente che finanzia</label>
      <input
        id={id('funder')}
        maxLength={200}
        value={d.funder}
        onChange={(e) => set({ funder: e.target.value })}
      />
      <label htmlFor={id('summary')}>Descrizione</label>
      <textarea
        id={id('summary')}
        maxLength={4000}
        value={d.summary}
        onChange={(e) => set({ summary: e.target.value })}
      />
      <label htmlFor={id('region')}>Territorio</label>
      <select
        id={id('region')}
        value={d.region ?? ''}
        onChange={(e) => set({ region: e.target.value || null })}
      >
        <option value="">Tutta Italia</option>
        {catalog.regions.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
      <fieldset>
        <legend>Per le aziende di</legend>
        {sectors.map(([s, label]) => (
          <label key={s} className="check">
            <input
              type="checkbox"
              checked={d.sectors.includes(s)}
              onChange={() =>
                set({
                  sectors: d.sectors.includes(s)
                    ? d.sectors.filter((x) => x !== s)
                    : [...d.sectors, s],
                })
              }
            />
            {label}
          </label>
        ))}
      </fieldset>
      <label htmlFor={id('opens')}>Apertura</label>
      <input
        id={id('opens')}
        type="date"
        value={d.opensOn ?? ''}
        onChange={(e) => set({ opensOn: e.target.value || null })}
      />
      <label htmlFor={id('closes')}>Chiusura</label>
      <input
        id={id('closes')}
        type="date"
        value={d.closesOn ?? ''}
        onChange={(e) => set({ closesOn: e.target.value || null })}
      />
      <label htmlFor={id('budget')}>Dotazione complessiva (€)</label>
      <input
        id={id('budget')}
        inputMode="decimal"
        value={d.totalBudget ?? ''}
        onChange={(e) => set({ totalBudget: e.target.value || null })}
      />
      <label htmlFor={id('rate')}>Percentuale del contributo (%)</label>
      <input
        id={id('rate')}
        inputMode="decimal"
        value={d.ratePercent ?? ''}
        onChange={(e) => set({ ratePercent: e.target.value || null })}
      />
      <label htmlFor={id('max')}>Contributo massimo per azienda (€)</label>
      <input
        id={id('max')}
        inputMode="decimal"
        value={d.maxGrant ?? ''}
        onChange={(e) => set({ maxGrant: e.target.value || null })}
      />
      <label htmlFor={id('expenses')}>Spese ammissibili (una per riga)</label>
      <textarea
        id={id('expenses')}
        value={expenses}
        onChange={(e) => {
          setSaved(false);
          setExpenses(e.target.value);
        }}
      />
      <label htmlFor={id('docs')}>
        Documenti richiesti (uno per riga; «(facoltativo)» in fondo se non obbligatorio)
      </label>
      <textarea
        id={id('docs')}
        value={docs}
        onChange={(e) => {
          setSaved(false);
          setDocs(e.target.value);
        }}
      />
      <fieldset>
        <legend>Requisiti</legend>
        <p className="muted">
          Il testo del requisito come nel bando. Se si può leggere sui dati dell’azienda, aggiungi
          una condizione: altrimenti resta «da verificare».
        </p>
        {d.requirements.map((r, i) => (
          <div key={i} className="card">
            <label htmlFor={id(`req-${i}`)}>Requisito {i + 1}</label>
            <input
              id={id(`req-${i}`)}
              maxLength={600}
              value={r.text}
              onChange={(e) =>
                set({
                  requirements: d.requirements.map((x, j) =>
                    j === i ? { ...x, text: e.target.value } : x,
                  ),
                })
              }
            />
            <ConditionEditor
              catalog={catalog}
              name={id(`cond-${i}`)}
              value={r.condition}
              emptyText="Nessuna condizione: da verificare sul testo del bando."
              onChange={(condition) =>
                set({
                  requirements: d.requirements.map((x, j) => (j === i ? { ...x, condition } : x)),
                })
              }
            />
            <button
              type="button"
              className="secondary"
              onClick={() => set({ requirements: d.requirements.filter((_, j) => j !== i) })}
            >
              Togli il requisito
            </button>
          </div>
        ))}
        <button
          type="button"
          className="secondary"
          onClick={() => set({ requirements: [...d.requirements, { text: '', condition: null }] })}
        >
          Aggiungi un requisito
        </button>
      </fieldset>
      <label htmlFor={id('url')}>Indirizzo della fonte ufficiale (https://…)</label>
      <input
        id={id('url')}
        maxLength={500}
        value={d.sourceUrl}
        onChange={(e) => set({ sourceUrl: e.target.value })}
      />
      <label htmlFor={id('pdf')}>Documento ufficiale del bando (PDF)</label>
      {version.source && (
        <p className="muted">
          Allegato: {version.source.fileName} · SHA-256 {version.source.sha256.slice(0, 16)}…
        </p>
      )}
      <input
        id={id('pdf')}
        type="file"
        accept="application/pdf"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) upload.mutate(file);
        }}
      />
      {upload.isError && <Problem error={upload.error} />}
      {version.missing.length > 0 && (
        <p className="muted">Per pubblicare manca: {version.missing.join(', ')}.</p>
      )}
      <div className="actions">
        <button type="submit" disabled={save.isPending}>
          Salva la bozza
        </button>
        <button type="button" disabled={publish.isPending} onClick={() => publish.mutate()}>
          Salva e pubblica
        </button>
      </div>
      {saved && <p role="status">Bozza salvata.</p>}
      {save.isError && <Problem error={save.error} />}
      {publish.isError && <Problem error={publish.error} />}
      {publish.isSuccess && (
        <p role="status">Pubblicato: avvisate {publish.data.notified} aziende.</p>
      )}
    </form>
  );
}
