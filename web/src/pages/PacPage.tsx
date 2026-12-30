import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { allows, type Me } from '../api/client';
import { hectares, italianDate, toSquareMetres, type AreaUnit } from '../api/land';
import {
  describeChecklistEvent,
  describePacCheck,
  describePacError,
  PAC_INTERVENTION_TYPE_LABELS,
  PAC_REQUEST_STATUS_LABELS,
  PAC_RULE_SCOPES,
  PAC_STATE_LABELS,
  shownQuestionIds,
  yearsText,
  type Campaign,
  type CampaignLine,
  type Checklist as ChecklistData,
  type ChecklistItem,
  type ChecklistQuestion,
  type PacVerification,
  type PacAnswer,
  type PacChecklistStatus,
  type CampaignSummary,
  type CropPlanProposal,
  type PacCampaignState,
  type PacIntervention,
  type PacInterventionType,
  type PacPlot,
  type PacRequestStatus,
  type PacPackage,
} from '../api/pac';
import { useSession } from '../session/session';

import { CampaignAnomalies } from './PacAnomalies';
import { CampaignControls, ItemReview, useArchive, useControls } from './PacControls';
import { CampaignDossier } from './PacDossier';
import { CampaignPackages, packagesKey } from './PacPackages';
import { CampaignRequests } from './PacRequests';

import type { ReceivedGrant } from '../api/delegations';
import type { ArchiveDocument } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/** Fase 5A: the CAP campaigns of the company. */
export function PacPage({ me }: { me: Me }) {
  const staff = me.current.role !== 'MEMBER';
  const manages = staff && allows(me, 'pac_campaign.manage');
  return (
    <>
      <h1>Campagne PAC</h1>
      <Pac
        apiBase="/pac"
        documentsPath="/documents"
        canManage={manages}
        owner={null}
        canPrepare={manages}
        canDownload={staff && allows(me, 'document.read')}
        canApprove={me.current.role === 'ADMIN'}
      />
    </>
  );
}

/** Fase 5A: the CAP campaigns of a company through a delegation that covers them. */
export function DelegatedPacPage() {
  const { grantId = '' } = useParams();
  // Fase 6A-1: «Aziende assistite» opens a campaign directly.
  const [search] = useSearchParams();
  const { api } = useSession();
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const grant = grants.data?.find((g) => g.id === grantId);
  return (
    <>
      <p>
        {/* Fase 6A-2: back where the CAA came from. */}
        {search.get('da') === 'assistite' ? (
          <Link to="/aziende-assistite">← Aziende assistite</Link>
        ) : search.get('da') === 'cruscotto' ? (
          <Link to="/lavoro-aziende">← Il lavoro sulle aziende</Link>
        ) : (
          <Link to="/deleghe">← Deleghe</Link>
        )}
      </p>
      <h1>Campagne PAC{grant ? ` di ${grant.grantor.name}` : ''}</h1>
      {grants.isError && <Problem error={grants.error} />}
      {grant && (
        <Pac
          apiBase={`/grants/${grantId}/pac`}
          documentsPath={grant.documents ? `/grants/${grantId}/documents` : null}
          canManage={grant.operations.includes('UPDATE')}
          owner={grant.grantor.name}
          canPrepare={grant.operations.includes('EXPORT')}
          canDownload
          canApprove={false}
          initialOpen={search.get('campagna')}
        />
      )}
    </>
  );
}

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describePacError(error)}
    </p>
  );
}

type PacProps = {
  apiBase: string;
  /** Where to choose the proof of the delivery from; null when the archive is not reachable. */
  documentsPath: string | null;
  canManage: boolean;
  owner: string | null;
  /** Fase 5E-1: who may prepare a delivery package, and who may approve it. */
  canPrepare: boolean;
  /** A1: who may open one: in the company, who reads the whole archive. */
  canDownload: boolean;
  canApprove: boolean;
  /** The campaign to open at once, if any. */
  initialOpen?: string | null;
};

function Pac({
  apiBase,
  documentsPath,
  canManage,
  owner,
  canPrepare,
  canDownload,
  canApprove,
  initialOpen = null,
}: PacProps) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: ['pac', apiBase, 'campaigns'],
    queryFn: () => api<CampaignSummary[]>(`${apiBase}/campaigns`),
  });
  const [open, setOpen] = useState<string | null>(initialOpen);
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [agency, setAgency] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api<{ id: string }>(`${apiBase}/campaigns`, {
        method: 'POST',
        body: { year: Number(year), payingAgency: agency.trim() || null },
      }),
    onSuccess: async (created) => {
      setAgency('');
      await queryClient.invalidateQueries({ queryKey: ['pac', apiBase] });
      setOpen(created.id);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  const rows = list.data ?? [];

  if (open) {
    return (
      <CampaignDetail
        apiBase={apiBase}
        documentsPath={documentsPath}
        canManage={canManage}
        owner={owner}
        canPrepare={canPrepare}
        canDownload={canDownload}
        canApprove={canApprove}
        id={open}
        onClose={() => setOpen(null)}
      />
    );
  }
  return (
    <>
      <p className="muted">
        {owner ? `Stai lavorando sui dati di ${owner}. ` : ''}
        Una campagna per ogni anno: organismo pagatore, interventi richiesti e superfici degli
        appezzamenti. Se l’azienda abbia diritto a un intervento non lo decide SinfonIA: quello che
        può essere sbagliato è mostrato «da verificare».
      </p>
      {list.isError && <Problem error={list.error} />}
      {list.isSuccess && rows.length === 0 && <p className="muted">Nessuna campagna ancora.</p>}
      {rows.length > 0 && (
        <ul className="list cards">
          {rows.map((c) => (
            <li key={c.id} className="card">
              <p>
                <strong>Campagna {c.year}</strong>{' '}
                <span className={`badge ${c.state === 'TO_INTEGRATE' ? 'warn' : ''}`}>
                  {c.stateLabel}
                </span>
              </p>
              <p className="muted">
                {c.payingAgency ?? 'Organismo pagatore da indicare'} · {c.interventions}{' '}
                {c.interventions === 1 ? 'intervento' : 'interventi'} · {hectares(c.area)}
              </p>
              <button type="button" className="secondary" onClick={() => setOpen(c.id)}>
                Apri la campagna {c.year}
              </button>
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form className="card form" onSubmit={submit} aria-labelledby="pac-new-title">
          <h2 id="pac-new-title">Nuova campagna</h2>
          <label htmlFor="pac-year">Anno</label>
          <input
            id="pac-year"
            inputMode="numeric"
            maxLength={4}
            value={year}
            onChange={(e) => setYear(e.target.value)}
          />
          <label htmlFor="pac-agency">Organismo pagatore (facoltativo)</label>
          <input
            id="pac-agency"
            maxLength={120}
            placeholder="es. AGEA, ARPEA, AVEPA…"
            value={agency}
            onChange={(e) => setAgency(e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={!/^\d{4}$/.test(year) || create.isPending}>
              Crea la campagna
            </button>
          </span>
          {create.isError && <Problem error={create.error} />}
        </form>
      )}
    </>
  );
}

// --- one campaign --------------------------------------------------------------------------------

function CampaignDetail({
  apiBase,
  documentsPath,
  canManage,
  owner,
  canPrepare,
  canDownload,
  canApprove,
  id,
  onClose,
}: {
  apiBase: string;
  documentsPath: string | null;
  canManage: boolean;
  owner: string | null;
  canPrepare: boolean;
  /** A1: who may open one: in the company, who reads the whole archive. */
  canDownload: boolean;
  canApprove: boolean;
  id: string;
  onClose: () => void;
}) {
  const { api } = useSession();
  const detail = useQuery({
    queryKey: ['pac', apiBase, 'campaign', id],
    queryFn: () => api<Campaign>(`${apiBase}/campaigns/${id}`),
  });
  const c = detail.data;
  const change = canManage && Boolean(c?.editable);
  return (
    <>
      <p>
        <button type="button" className="link" onClick={onClose}>
          ← Tutte le campagne
        </button>
      </p>
      {detail.isError && <Problem error={detail.error} />}
      {c && (
        <>
          <h2>
            Campagna {c.year}{' '}
            <span className={`badge ${c.state === 'TO_INTEGRATE' ? 'warn' : ''}`}>
              {c.stateLabel}
            </span>
          </h2>
          <p className="muted">
            {c.interventions}{' '}
            {c.interventions === 1 ? 'intervento non escluso' : 'interventi non esclusi'} ·{' '}
            {hectares(c.area)}
            {c.deliveredAt ? ` · consegnata il ${italianDate(c.deliveredAt.slice(0, 10))}` : ''}
          </p>
          {c.delivery && <p>Prova della consegna: {c.delivery.title}</p>}
          {!c.delivery && c.deliveryPackage && (
            <p>
              Prova della consegna: pacchetto ricevuto da {c.deliveryPackage.recipientName}
              {c.deliveryPackage.receivedAt
                ? ` il ${italianDate(c.deliveryPackage.receivedAt.slice(0, 10))}`
                : ''}
            </p>
          )}
          {!c.editable && canManage && c.state !== 'CLOSED' && (
            <p className="muted">
              La campagna è «{c.stateLabel}»: per cambiarne i dati riportala in verifica.
            </p>
          )}
          <Checks campaign={c} />
          <CampaignRequests
            apiBase={apiBase}
            campaignId={c.id}
            canManage={canManage && c.state !== 'CLOSED'}
            owner={owner}
            documentsPath={documentsPath}
            integrating={c.state === 'TO_INTEGRATE'}
          />
          <CampaignAnomalies
            apiBase={apiBase}
            campaignId={c.id}
            canManage={canManage}
            delegated={owner !== null}
            documentsPath={documentsPath}
          />
          <Checklist
            apiBase={apiBase}
            documentsPath={documentsPath}
            canManage={canManage}
            campaignId={c.id}
          />
          <ControlsOf
            apiBase={apiBase}
            documentsPath={documentsPath}
            canManage={canManage}
            campaignId={c.id}
          />
          <CampaignDossier apiBase={apiBase} campaignId={c.id} />
          <CampaignPackages
            apiBase={apiBase}
            campaignId={c.id}
            canPrepare={canPrepare}
            canDownload={canDownload}
            canManage={canManage}
            canApprove={canApprove}
            owner={owner}
          />
          {c.practices && (
            <section aria-labelledby="pac-practices">
              <h3 id="pac-practices">Pratiche della domanda PAC {c.year}</h3>
              {c.practices.length === 0 ? (
                <p className="muted">Nessuna pratica di domanda PAC per questo anno.</p>
              ) : (
                <ul className="plain">
                  {c.practices.map((p) => (
                    <li key={p.id}>
                      {apiBase === '/pac' ? <Link to={`/pratiche/${p.id}`}>{p.name}</Link> : p.name}{' '}
                      <span className="muted">({p.status})</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          <CampaignFields apiBase={apiBase} campaign={c} canChange={change} />
          <section aria-labelledby="pac-lines">
            <h3 id="pac-lines">Interventi</h3>
            {c.lines.length === 0 && <p className="muted">Nessun intervento ancora.</p>}
            {c.lines.map((l) => (
              <LineCard key={l.id} apiBase={apiBase} campaign={c} line={l} canChange={change} />
            ))}
            {change && <AddIntervention apiBase={apiBase} campaign={c} />}
          </section>
          {canManage && c.next.length > 0 && (
            <StateChange apiBase={apiBase} documentsPath={documentsPath} campaign={c} />
          )}
          <History campaign={c} />
        </>
      )}
    </>
  );
}

/** Fase 5D-2A: the controls of the campaign, with the items of its checklist to choose from. */
function ControlsOf({
  apiBase,
  documentsPath,
  canManage,
  campaignId,
}: {
  apiBase: string;
  documentsPath: string | null;
  canManage: boolean;
  campaignId: string;
}) {
  const { api } = useSession();
  const list = useQuery({
    queryKey: ['pac', apiBase, 'checklist', campaignId],
    queryFn: () => api<ChecklistData>(`${apiBase}/campaigns/${campaignId}/checklist`),
  });
  const archive = useArchive(documentsPath, canManage);
  return (
    <CampaignControls
      apiBase={apiBase}
      campaignId={campaignId}
      canManage={canManage}
      archive={archive}
      items={list.data?.items ?? []}
    />
  );
}

function useRefresh(apiBase: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ['pac', apiBase] });
}

function Checks({ campaign }: { campaign: Campaign }) {
  if (campaign.checks.length === 0) {
    return <p className="muted">Nulla da verificare.</p>;
  }
  return (
    <section aria-labelledby="pac-checks">
      <h3 id="pac-checks">Da verificare</h3>
      <ul className="plain">
        {campaign.checks.map((ch, i) => (
          <li key={i}>⚠️ {describePacCheck(ch)}</li>
        ))}
      </ul>
    </section>
  );
}

// --- Fase 5C: the checklist of the campaign ---------------------------------------------------------

function Checklist({
  apiBase,
  documentsPath,
  canManage,
  campaignId,
}: {
  apiBase: string;
  documentsPath: string | null;
  canManage: boolean;
  campaignId: string;
}) {
  const { api } = useSession();
  const list = useQuery({
    queryKey: ['pac', apiBase, 'checklist', campaignId],
    queryFn: () => api<ChecklistData>(`${apiBase}/campaigns/${campaignId}/checklist`),
  });
  const documents = useQuery({
    queryKey: ['pac-documents', documentsPath],
    queryFn: () => api<{ items: ArchiveDocument[] }>(`${documentsPath}?state=active&limit=100`),
    enabled: Boolean(canManage && documentsPath && list.data?.editable),
    retry: false,
  });
  const data = list.data;
  const canWork = canManage && Boolean(data?.editable);
  // Fase 5D-2A: verifications go on until the campaign is closed, after the delivery too.
  const canCheck = canManage && Boolean(data) && data?.state !== 'CLOSED';
  const controls = useControls(apiBase, campaignId);
  const archive = useArchive(documentsPath, canCheck);
  const checksOf = (itemId: string) =>
    (controls.data?.checks ?? []).filter((c) => c.itemId === itemId);
  const live = (data?.items ?? []).filter((i) => !i.removed);
  const shown = live.filter((i) => i.effective !== 'NOT_APPLICABLE');
  const notApplicable = live.filter((i) => i.effective === 'NOT_APPLICABLE');
  const removed = (data?.items ?? []).filter((i) => i.removed);
  return (
    <section aria-labelledby="pac-checklist">
      <h3 id="pac-checklist">Adempimenti</h3>
      {list.isError && <Problem error={list.error} />}
      {data && (
        <>
          <p className="muted">
            Dalle regole PAC pubblicate, valutate il {italianDate(data.evaluatedOn)} sui dati
            dell’azienda: {data.counts.applies}{' '}
            {data.counts.applies === 1 ? 'si applica' : 'si applicano'}, {data.counts.toVerify} da
            verificare, {data.counts.notApplicable} non si{' '}
            {data.counts.notApplicable === 1 ? 'applica' : 'applicano'}. Quello che è incerto resta
            «da verificare» finché una persona non decide.
          </p>
          {data.frozen && (
            <p className="muted">
              La campagna è consegnata o chiusa: la checklist resta com’era allora.
            </p>
          )}
          {live.length === 0 && <p className="muted">Nessuna regola PAC pubblicata per ora.</p>}
          {data.editable && data.blocking.length > 0 && (
            <div className="card" role="note" aria-label="Cosa blocca «pronta»">
              <p>
                <strong>La campagna non può diventare «pronta»</strong> finché queste evidenze
                critiche non hanno un documento verificato (oppure la voce non è segnata «non
                pertinente» con il motivo):
              </p>
              <ul className="plain">
                {data.blocking.map((b) => (
                  <li key={b.itemId}>
                    ⛔ {b.ruleCode} · {b.title}: {b.evidence.map((e) => `«${e}»`).join(', ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {PAC_RULE_SCOPES.map((scope) => {
            const group = shown.filter((i) => i.scope === scope);
            if (group.length === 0) return null;
            return (
              <section key={scope} aria-labelledby={`pac-scope-${scope}`}>
                <h4 id={`pac-scope-${scope}`}>{group[0].scopeLabel}</h4>
                {scope === 'OTHER_OBLIGATION' && (
                  <p className="muted">
                    Non sono requisiti della PAC: altri obblighi dell’azienda, tenuti qui per
                    comodità.
                  </p>
                )}
                {group.map((i) => (
                  <ChecklistCard
                    key={i.id}
                    apiBase={apiBase}
                    item={i}
                    canWork={canWork}
                    documents={documentsPath ? (documents.data?.items ?? []) : null}
                    checks={checksOf(i.id)}
                    canCheck={canCheck}
                    archive={archive}
                  />
                ))}
              </section>
            );
          })}
          {notApplicable.length > 0 && (
            <details>
              <summary>Non si applicano ({notApplicable.length})</summary>
              {notApplicable.map((i) => (
                <ChecklistCard
                  key={i.id}
                  apiBase={apiBase}
                  item={i}
                  canWork={canWork}
                  documents={null}
                  checks={checksOf(i.id)}
                  canCheck={false}
                  archive={null}
                />
              ))}
            </details>
          )}
          {removed.length > 0 && (
            <details>
              <summary>Regole non più pubblicate ({removed.length})</summary>
              <ul className="plain">
                {removed.map((i) => (
                  <li key={i.id}>
                    {i.ruleCode} v{i.ruleVersion} · {i.title}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {data.events.length > 0 && (
            <details>
              <summary>Storico della checklist</summary>
              <ul className="plain">
                {data.events.map((e) => (
                  <li key={e.id}>
                    <span className="muted">{new Date(e.createdAt).toLocaleString('it-IT')}</span>{' '}
                    {describeChecklistEvent(e)}
                    {e.changedBy ? ` · ${e.changedBy}` : ' · SinfonIA'}
                    {e.byDelegation ? ' (tramite delega)' : ''}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

// --- Fase 5D-1: the questions of a rule --------------------------------------------------------------

/** The value of a field of the form, as the server wants it; undefined when not valid. */
function answerOf(q: ChecklistQuestion, raw: string): PacAnswer | null | undefined {
  if (raw.trim() === '') return null;
  if (q.type === 'boolean') return raw === 'true';
  if (q.type === 'number') {
    const n = Number(raw.replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
  }
  return raw;
}

function rawOf(value: PacAnswer | null): string {
  return value === null ? '' : String(value);
}

function Questions({
  apiBase,
  item,
  canWork,
}: {
  apiBase: string;
  item: ChecklistItem;
  canWork: boolean;
}) {
  const { api } = useSession();
  const refresh = useRefresh(apiBase);
  const start = () => Object.fromEntries(item.questions.map((q) => [q.id, rawOf(q.answer)]));
  const [draft, setDraft] = useState<Record<string, string>>(start);
  const save = useMutation({
    mutationFn: (answers: Record<string, PacAnswer | null>) =>
      api(`${apiBase}/checklist-items/${item.id}/answers`, { method: 'POST', body: { answers } }),
    onSuccess: refresh,
  });
  const values = Object.fromEntries(
    item.questions.map((q) => [q.id, answerOf(q, draft[q.id] ?? '') ?? null]),
  );
  const shown = shownQuestionIds(item.questions, values);
  const changed = item.questions.filter((q) => (draft[q.id] ?? '') !== rawOf(q.answer));
  const invalid = changed.some((q) => answerOf(q, draft[q.id] ?? '') === undefined);
  const id = `pac-q-${item.id}`;
  return (
    <section aria-labelledby={id}>
      <p id={id}>
        <strong>Domande</strong>{' '}
        <span className="muted">
          (le risposte sono una dichiarazione dell’azienda: dicono se la regola si applica, non che
          l’azienda è in regola)
        </span>
      </p>
      {!canWork ? (
        <ul className="plain">
          {item.questions
            .filter((q) => q.shown)
            .map((q) => (
              <li key={q.id}>
                {q.text}: <strong>{q.answerText ?? 'senza risposta'}</strong>
              </li>
            ))}
        </ul>
      ) : (
        <form
          className="form"
          aria-label={`Domande di ${item.ruleCode}`}
          onSubmit={(e) => {
            e.preventDefault();
            const answers: Record<string, PacAnswer | null> = {};
            for (const q of changed) answers[q.id] = answerOf(q, draft[q.id] ?? '') ?? null;
            save.mutate(answers);
          }}
        >
          {item.questions
            .filter((q) => shown.has(q.id))
            .map((q) => {
              const field = `${id}-${q.id}`;
              const set = (v: string) => setDraft((d) => ({ ...d, [q.id]: v }));
              return (
                <div key={q.id}>
                  <label htmlFor={field}>
                    {q.text}
                    {q.type === 'number' && q.unit ? ` (${q.unit})` : ''}
                  </label>
                  {q.type === 'number' ? (
                    <input
                      id={field}
                      inputMode="decimal"
                      value={draft[q.id] ?? ''}
                      onChange={(e) => set(e.target.value)}
                    />
                  ) : (
                    <select
                      id={field}
                      value={draft[q.id] ?? ''}
                      onChange={(e) => set(e.target.value)}
                    >
                      <option value="">Senza risposta</option>
                      {q.type === 'boolean' ? (
                        <>
                          <option value="true">Sì</option>
                          <option value="false">No</option>
                        </>
                      ) : (
                        q.options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))
                      )}
                    </select>
                  )}
                </div>
              );
            })}
          {invalid && <p role="alert">Scrivi un numero valido.</p>}
          <span className="actions">
            <button
              type="submit"
              className="secondary"
              disabled={changed.length === 0 || invalid || save.isPending}
            >
              Salva le risposte
            </button>
          </span>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </section>
  );
}
const MARK = (v: boolean | null) => (v === true ? '✓' : v === false ? '✗' : '?');

function ChecklistCard({
  apiBase,
  item,
  canWork,
  documents,
  checks,
  canCheck,
  archive,
}: {
  apiBase: string;
  item: ChecklistItem;
  canWork: boolean;
  /** The archive to choose evidence from; null when not reachable. */
  documents: ArchiveDocument[] | null;
  /** Fase 5D-2A: the verifications of the item, and whether one may be recorded now. */
  checks: PacVerification[];
  canCheck: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['pac', apiBase] });
  const [deciding, setDeciding] = useState<'APPLIES' | 'NOT_APPLICABLE' | ''>('');
  const [why, setWhy] = useState('');
  const [statusTo, setStatusTo] = useState<PacChecklistStatus | ''>('');
  const [statusWhy, setStatusWhy] = useState('');
  const [evidence, setEvidence] = useState('');
  const [documentId, setDocumentId] = useState('');
  const post = useMutation({
    mutationFn: (x: { path: string; body?: unknown; method?: 'POST' | 'DELETE' }) =>
      api(`${apiBase}${x.path}`, { method: x.method ?? 'POST', body: x.body }),
    onSuccess: async () => {
      setDeciding('');
      setWhy('');
      setStatusTo('');
      setStatusWhy('');
      setEvidence('');
      setDocumentId('');
      await refresh();
    },
  });
  const id = `pac-item-${item.id}`;
  const badge =
    item.effective === 'TO_VERIFY' ? 'warn' : item.effective === 'NOT_APPLICABLE' ? 'muted' : '';
  return (
    <article className="card" aria-labelledby={id}>
      <h5 id={id}>
        {item.ruleCode} · {item.title}
        {item.reference ? ` (${item.reference})` : ''}{' '}
        <span className={`badge ${badge}`}>{item.effectiveLabel}</span>{' '}
        {item.effective !== 'NOT_APPLICABLE' && (
          <span className={`badge ${item.status === 'TO_DO' ? '' : 'ok'}`}>{item.statusLabel}</span>
        )}
      </h5>
      {item.change && (
        <p role="status">
          ⚠️{' '}
          {item.change.kind === 'RULE'
            ? 'La regola è cambiata'
            : 'I dati della campagna o dell’azienda sono cambiati'}{' '}
          il {new Date(item.change.at).toLocaleDateString('it-IT')}.{' '}
          {canWork && (
            <button
              type="button"
              className="link"
              disabled={post.isPending}
              onClick={() => post.mutate({ path: `/checklist-items/${item.id}/seen` })}
            >
              Ho visto
            </button>
          )}
        </p>
      )}
      {item.summary && <p>{item.summary}</p>}
      <p className="muted">
        Versione {item.ruleVersion} · certezza della regola: {item.certaintyLabel}
        {item.sources.length > 0 && ' · fonti: '}
        {item.sources.map((src, n) => (
          <span key={n}>
            {n > 0 ? '; ' : ''}
            {src.url ? (
              <a href={src.url} target="_blank" rel="noreferrer">
                {src.reference ?? src.url}
              </a>
            ) : (
              src.reference
            )}
          </span>
        ))}
      </p>
      <details>
        <summary>Perché: {item.outcomeLabel.toLowerCase()}</summary>
        <ul className="plain">
          {item.reasons.map((r, n) => (
            <li key={n}>
              {MARK(r.value)} {r.text}
            </li>
          ))}
        </ul>
        {item.missing.length > 0 && <p>Dati mancanti: {item.missing.join(', ')}</p>}
      </details>
      {item.questions.length > 0 && <Questions apiBase={apiBase} item={item} canWork={canWork} />}
      {item.decision && (
        <p>
          Decisione: «{item.effectiveLabel}» – {item.decision.reason}
          {item.decision.by ? ` (${item.decision.by})` : ''}
        </p>
      )}
      {item.deadline && item.effective !== 'NOT_APPLICABLE' && (
        <p>
          Scadenza: {item.deadline.text} – <strong>{italianDate(item.deadline.date)}</strong>
          {item.deadline.certainty === 'TO_VERIFY' ? ' (da verificare)' : ''}
        </p>
      )}
      {item.effective !== 'NOT_APPLICABLE' && (
        <ItemReview
          apiBase={apiBase}
          item={item}
          checks={checks}
          canCheck={canCheck}
          archive={archive}
        />
      )}
      {item.status !== 'TO_DO' && item.statusReason && (
        <p className="muted">
          {item.statusLabel}: {item.statusReason}
        </p>
      )}
      {item.evidence.length > 0 && item.effective !== 'NOT_APPLICABLE' && (
        <>
          <p>Evidenze richieste:</p>
          <ul className="plain">
            {item.evidence.map((e) => (
              <li key={e.label}>
                {e.state === 'PRESENT' ? '✅' : e.state === 'TO_VERIFY' ? '🕓' : '⬜'} {e.label}
                {e.critical && (
                  <>
                    {' '}
                    <span className="badge warn">critica</span>
                  </>
                )}
                {!e.required && ' (non più richiesta)'}
                {e.state === 'TO_VERIFY' && ' – documento ancora da verificare'}
                {e.documents.map((d) => (
                  <span key={d.linkId}>
                    {' · '}
                    {d.title ?? 'documento riservato'}
                    {d.archived ? ' (archiviato)' : ''}
                    {canWork && (
                      <button
                        type="button"
                        className="link"
                        aria-label={`Togli ${d.title ?? 'il documento'} da «${e.label}»`}
                        disabled={post.isPending}
                        onClick={() =>
                          post.mutate({ path: `/checklist-evidence/${d.linkId}`, method: 'DELETE' })
                        }
                      >
                        togli
                      </button>
                    )}
                  </span>
                ))}
              </li>
            ))}
          </ul>
          {canWork && documents && (
            <span className="actions">
              <label htmlFor={`${id}-ev`}>Evidenza</label>
              <select
                id={`${id}-ev`}
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
              >
                <option value="">Scegli…</option>
                {item.evidence
                  .filter((e) => e.required)
                  .map((e) => (
                    <option key={e.label} value={e.label}>
                      {e.label}
                    </option>
                  ))}
              </select>
              <label htmlFor={`${id}-doc`}>Documento dell’archivio</label>
              <select
                id={`${id}-doc`}
                value={documentId}
                onChange={(e) => setDocumentId(e.target.value)}
              >
                <option value="">Scegli…</option>
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="secondary"
                disabled={!evidence || !documentId || post.isPending}
                onClick={() =>
                  post.mutate({
                    path: `/checklist-items/${item.id}/evidence`,
                    body: { evidence, documentId },
                  })
                }
              >
                Collega
              </button>
            </span>
          )}
        </>
      )}
      {canWork && item.outcome === 'TO_VERIFY' && (
        <form
          className="form"
          aria-label={`Decisione su ${item.ruleCode}`}
          onSubmit={(e) => {
            e.preventDefault();
            post.mutate({
              path: `/checklist-items/${item.id}/decision`,
              body: { decision: deciding, reason: why.trim() },
            });
          }}
        >
          <label htmlFor={`${id}-decision`}>Decisione dopo la verifica</label>
          <select
            id={`${id}-decision`}
            value={deciding}
            onChange={(e) => setDeciding(e.target.value as 'APPLIES' | 'NOT_APPLICABLE' | '')}
          >
            <option value="">Scegli…</option>
            <option value="APPLIES">Si applica</option>
            <option value="NOT_APPLICABLE">Non si applica</option>
          </select>
          {deciding && (
            <>
              <label htmlFor={`${id}-why`}>Motivo (obbligatorio)</label>
              <textarea
                id={`${id}-why`}
                rows={2}
                maxLength={1000}
                value={why}
                onChange={(e) => setWhy(e.target.value)}
              />
            </>
          )}
          <span className="actions">
            <button type="submit" disabled={!deciding || !why.trim() || post.isPending}>
              Salva la decisione
            </button>
            {item.decision && (
              <button
                type="button"
                className="link"
                disabled={post.isPending}
                onClick={() =>
                  post.mutate({
                    path: `/checklist-items/${item.id}/decision`,
                    body: { decision: null },
                  })
                }
              >
                Annulla la decisione
              </button>
            )}
          </span>
        </form>
      )}
      {canWork && item.effective !== 'NOT_APPLICABLE' && (
        <div className="actions" role="group" aria-label={`Lavoro su ${item.ruleCode}`}>
          {item.status !== 'DONE' && (
            <button
              type="button"
              className="secondary"
              disabled={post.isPending}
              onClick={() =>
                post.mutate({
                  path: `/checklist-items/${item.id}/status`,
                  body: { status: 'DONE' },
                })
              }
            >
              Segna come fatto
            </button>
          )}
          {item.status !== 'NOT_RELEVANT' && (
            <button
              type="button"
              className="secondary"
              aria-pressed={statusTo === 'NOT_RELEVANT'}
              onClick={() => setStatusTo(statusTo === 'NOT_RELEVANT' ? '' : 'NOT_RELEVANT')}
            >
              Non pertinente…
            </button>
          )}
          {item.status !== 'TO_DO' && (
            <button
              type="button"
              className="link"
              disabled={post.isPending}
              onClick={() =>
                post.mutate({
                  path: `/checklist-items/${item.id}/status`,
                  body: { status: 'TO_DO' },
                })
              }
            >
              Riapri
            </button>
          )}
        </div>
      )}
      {statusTo === 'NOT_RELEVANT' && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            post.mutate({
              path: `/checklist-items/${item.id}/status`,
              body: { status: 'NOT_RELEVANT', reason: statusWhy.trim() },
            });
          }}
        >
          <label htmlFor={`${id}-nr`}>Perché non è pertinente (obbligatorio)</label>
          <textarea
            id={`${id}-nr`}
            rows={2}
            maxLength={1000}
            value={statusWhy}
            onChange={(e) => setStatusWhy(e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={!statusWhy.trim() || post.isPending}>
              Segna come non pertinente
            </button>
          </span>
        </form>
      )}
      {post.isError && <Problem error={post.error} />}
    </article>
  );
}

function CampaignFields({
  apiBase,
  campaign,
  canChange,
}: {
  apiBase: string;
  campaign: Campaign;
  canChange: boolean;
}) {
  const { api } = useSession();
  const refresh = useRefresh(apiBase);
  const [editing, setEditing] = useState(false);
  const [agency, setAgency] = useState(campaign.payingAgency ?? '');
  const [notes, setNotes] = useState(campaign.notes ?? '');
  const save = useMutation({
    mutationFn: () =>
      api(`${apiBase}/campaigns/${campaign.id}`, {
        method: 'PATCH',
        body: { payingAgency: agency.trim() || null, notes: notes.trim() || null },
      }),
    onSuccess: async () => {
      setEditing(false);
      await refresh();
    },
  });
  if (!editing) {
    return (
      <section aria-labelledby="pac-fields">
        <h3 id="pac-fields">Dati della campagna</h3>
        <p>Organismo pagatore: {campaign.payingAgency ?? <em>da indicare</em>}</p>
        {campaign.notes && <p className="muted">{campaign.notes}</p>}
        {canChange && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setAgency(campaign.payingAgency ?? '');
              setNotes(campaign.notes ?? '');
              setEditing(true);
            }}
          >
            Modifica i dati
          </button>
        )}
      </section>
    );
  }
  return (
    <form
      className="card form"
      aria-labelledby="pac-fields-title"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h3 id="pac-fields-title">Dati della campagna</h3>
      <label htmlFor="pac-edit-agency">Organismo pagatore</label>
      <input
        id="pac-edit-agency"
        maxLength={120}
        value={agency}
        onChange={(e) => setAgency(e.target.value)}
      />
      <label htmlFor="pac-edit-notes">Note</label>
      <textarea
        id="pac-edit-notes"
        rows={2}
        maxLength={1000}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <span className="actions">
        <button type="submit" disabled={save.isPending}>
          Salva
        </button>
        <button type="button" className="link" onClick={() => setEditing(false)}>
          Annulla
        </button>
      </span>
      {save.isError && <Problem error={save.error} />}
    </form>
  );
}

const STATUSES = Object.keys(PAC_REQUEST_STATUS_LABELS) as PacRequestStatus[];

function LineCard({
  apiBase,
  campaign,
  line,
  canChange,
}: {
  apiBase: string;
  campaign: Campaign;
  line: CampaignLine;
  canChange: boolean;
}) {
  const { api } = useSession();
  const refresh = useRefresh(apiBase);
  const [removing, setRemoving] = useState(false);
  const status = useMutation({
    mutationFn: (next: PacRequestStatus) =>
      api(`${apiBase}/campaign-interventions/${line.id}`, {
        method: 'PATCH',
        body: { status: next },
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api(`${apiBase}/campaign-interventions/${line.id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const removeSurface = useMutation({
    mutationFn: (surfaceId: string) =>
      api(`${apiBase}/surfaces/${surfaceId}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  return (
    <article className="card" aria-label={`Intervento ${line.code}`}>
      <p>
        <strong>
          {line.code} · {line.name}
        </strong>{' '}
        {!line.verified && <span className="badge warn">non verificato</span>}
        {line.own && <span className="badge">dell’azienda</span>}
      </p>
      {canChange ? (
        <>
          <label htmlFor={`pac-status-${line.id}`}>Stato della richiesta</label>
          <select
            id={`pac-status-${line.id}`}
            value={line.status}
            disabled={status.isPending}
            onChange={(e) => status.mutate(e.target.value as PacRequestStatus)}
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {PAC_REQUEST_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </>
      ) : (
        <p className="muted">{line.statusLabel}</p>
      )}
      {line.notes && <p className="muted">{line.notes}</p>}
      {line.surfaces.length === 0 ? (
        <p className="muted">Nessuna superficie.</p>
      ) : (
        <ul className="plain" aria-label={`Superfici di ${line.code}`}>
          {line.surfaces.map((s) => (
            <li key={s.id}>
              {s.plotName}
              {s.crop ? ` · ${s.crop}` : ''} · {hectares(s.area)}{' '}
              {canChange && (
                <button
                  type="button"
                  className="link"
                  disabled={removeSurface.isPending}
                  onClick={() => removeSurface.mutate(s.id)}
                >
                  Togli {s.plotName}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="muted">Totale: {hectares(line.area)}</p>
      {canChange && <AddSurfaces apiBase={apiBase} campaign={campaign} line={line} />}
      {canChange &&
        (removing ? (
          <span className="actions">
            <button type="button" className="danger" onClick={() => remove.mutate()}>
              Conferma: togli {line.code} dalla campagna
            </button>
            <button type="button" className="link" onClick={() => setRemoving(false)}>
              Annulla
            </button>
          </span>
        ) : (
          <button type="button" className="link" onClick={() => setRemoving(true)}>
            Togli l’intervento
          </button>
        ))}
      {status.isError && <Problem error={status.error} />}
      {remove.isError && <Problem error={remove.error} />}
      {removeSurface.isError && <Problem error={removeSurface.error} />}
    </article>
  );
}

function AddSurfaces({
  apiBase,
  campaign,
  line,
}: {
  apiBase: string;
  campaign: Campaign;
  line: CampaignLine;
}) {
  const { api } = useSession();
  const refresh = useRefresh(apiBase);
  const [open, setOpen] = useState<'none' | 'manual' | 'plan'>('none');
  const [plotId, setPlotId] = useState('');
  const [crop, setCrop] = useState('');
  const [area, setArea] = useState('');
  const [unit, setUnit] = useState<AreaUnit>('ha');
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const plots = useQuery({
    queryKey: ['pac', apiBase, 'plots'],
    queryFn: () => api<PacPlot[]>(`${apiBase}/plots`),
    enabled: open === 'manual',
  });
  const plan = useQuery({
    queryKey: ['pac', apiBase, 'crop-plan', campaign.id],
    queryFn: () => api<CropPlanProposal>(`${apiBase}/campaigns/${campaign.id}/crop-plan`),
    enabled: open === 'plan',
  });
  const m2 = area.trim() ? toSquareMetres(area, unit) : null;
  const add = useMutation({
    mutationFn: (items: Array<{ plotId: string; crop: string | null; area: number }>) =>
      api(`${apiBase}/campaign-interventions/${line.id}/surfaces`, {
        method: 'POST',
        body: { items },
      }),
    onSuccess: async () => {
      setOpen('none');
      setPlotId('');
      setCrop('');
      setArea('');
      setChosen(new Set());
      await refresh();
    },
  });

  if (open === 'none') {
    return (
      <span className="actions">
        <button type="button" className="secondary" onClick={() => setOpen('manual')}>
          Aggiungi una superficie
        </button>
        <button type="button" className="secondary" onClick={() => setOpen('plan')}>
          Proponi dal piano colturale
        </button>
      </span>
    );
  }
  if (open === 'plan') {
    const lines = plan.data?.lines ?? [];
    return (
      <div className="card form">
        <h4>Dal piano colturale {campaign.year}</h4>
        {plan.isError && <Problem error={plan.error} />}
        {plan.isSuccess && plan.data.version === null && (
          <p className="muted">Nessun piano colturale approvato per il {campaign.year}.</p>
        )}
        {plan.isSuccess && plan.data.version !== null && (
          <>
            <p className="muted">
              Versione {plan.data.version} approvata il {italianDate(plan.data.approvedAt ?? '')}.
              Scegli le righe da usare per {line.code}.
            </p>
            {lines.map((l, i) => (
              <label key={i} className="check">
                <input
                  type="checkbox"
                  checked={chosen.has(i)}
                  onChange={() =>
                    setChosen((s) => {
                      const next = new Set(s);
                      if (next.has(i)) next.delete(i);
                      else next.add(i);
                      return next;
                    })
                  }
                />
                {l.plotName} · {l.crop} · {hectares(l.area)}
              </label>
            ))}
          </>
        )}
        <span className="actions">
          <button
            type="button"
            disabled={chosen.size === 0 || add.isPending}
            onClick={() =>
              add.mutate(
                [...chosen].map((i) => ({
                  plotId: lines[i].plotId,
                  crop: lines[i].crop,
                  area: lines[i].area,
                })),
              )
            }
          >
            Aggiungi le superfici scelte
          </button>
          <button type="button" className="link" onClick={() => setOpen('none')}>
            Annulla
          </button>
        </span>
        {add.isError && <Problem error={add.error} />}
      </div>
    );
  }
  const plotList = plots.data ?? [];
  return (
    <form
      className="card form"
      aria-label={`Nuova superficie per ${line.code}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (typeof m2 === 'number') add.mutate([{ plotId, crop: crop.trim() || null, area: m2 }]);
      }}
    >
      <label htmlFor={`pac-plot-${line.id}`}>Appezzamento</label>
      <select id={`pac-plot-${line.id}`} value={plotId} onChange={(e) => setPlotId(e.target.value)}>
        <option value="">Scegli…</option>
        {plotList.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} ({hectares(p.area)})
          </option>
        ))}
      </select>
      {plots.isError && <Problem error={plots.error} />}
      <label htmlFor={`pac-crop-${line.id}`}>Coltura (facoltativa)</label>
      <input
        id={`pac-crop-${line.id}`}
        maxLength={120}
        value={crop}
        onChange={(e) => setCrop(e.target.value)}
      />
      <label htmlFor={`pac-area-${line.id}`}>Superficie</label>
      <span className="actions">
        <input
          id={`pac-area-${line.id}`}
          inputMode="decimal"
          value={area}
          onChange={(e) => setArea(e.target.value)}
        />
        <select
          aria-label="Unità della superficie"
          value={unit}
          onChange={(e) => setUnit(e.target.value as AreaUnit)}
        >
          <option value="ha">ettari</option>
          <option value="m2">m²</option>
        </select>
      </span>
      {typeof m2 === 'string' && (
        <p className="error" role="alert">
          {m2}
        </p>
      )}
      <span className="actions">
        <button type="submit" disabled={!plotId || typeof m2 !== 'number' || add.isPending}>
          Aggiungi la superficie
        </button>
        <button type="button" className="link" onClick={() => setOpen('none')}>
          Annulla
        </button>
      </span>
      {add.isError && <Problem error={add.error} />}
    </form>
  );
}

const TYPES = Object.keys(PAC_INTERVENTION_TYPE_LABELS) as PacInterventionType[];

function AddIntervention({ apiBase, campaign }: { apiBase: string; campaign: Campaign }) {
  const { api } = useSession();
  const refresh = useRefresh(apiBase);
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState('');
  const [own, setOwn] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState<PacInterventionType>('DIRECT_PAYMENT');
  const choices = useQuery({
    queryKey: ['pac', apiBase, 'interventions', campaign.year, search.trim()],
    queryFn: () =>
      api<PacIntervention[]>(
        `${apiBase}/interventions?year=${campaign.year}${search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ''}`,
      ),
  });
  const already = new Set(campaign.lines.map((l) => l.interventionId));
  const list = (choices.data ?? []).filter((i) => !already.has(i.id));
  const add = useMutation({
    mutationFn: (interventionId: string) =>
      api(`${apiBase}/campaigns/${campaign.id}/interventions`, {
        method: 'POST',
        body: { interventionId },
      }),
    onSuccess: async () => {
      setChosen('');
      await refresh();
    },
  });
  const createOwn = useMutation({
    mutationFn: async () => {
      const created = await api<PacIntervention>(`${apiBase}/interventions`, {
        method: 'POST',
        body: { code, name, type, fromYear: campaign.year, toYear: campaign.year },
      });
      await api(`${apiBase}/campaigns/${campaign.id}/interventions`, {
        method: 'POST',
        body: { interventionId: created.id },
      });
    },
    onSuccess: async () => {
      setOwn(false);
      setCode('');
      setName('');
      await refresh();
    },
  });
  return (
    <div className="card form">
      <h4>Aggiungi un intervento</h4>
      <label htmlFor="pac-search">Cerca nel catalogo (codice o nome)</label>
      <input
        id="pac-search"
        maxLength={100}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <label htmlFor="pac-choice">Intervento</label>
      <select id="pac-choice" value={chosen} onChange={(e) => setChosen(e.target.value)}>
        <option value="">Scegli…</option>
        {list.map((i) => (
          <option key={i.id} value={i.id}>
            {i.code} · {i.name} ({i.typeLabel}
            {i.verified ? '' : ', non verificato'})
          </option>
        ))}
      </select>
      {choices.isSuccess && list.length === 0 && (
        <p className="muted">Nessun intervento del catalogo per il {campaign.year}.</p>
      )}
      <span className="actions">
        <button
          type="button"
          disabled={!chosen || add.isPending}
          onClick={() => add.mutate(chosen)}
        >
          Aggiungi alla campagna
        </button>
        {!own && (
          <button type="button" className="link" onClick={() => setOwn(true)}>
            Non c’è: scrivilo tu
          </button>
        )}
      </span>
      {add.isError && <Problem error={add.error} />}
      {own && (
        <>
          <p className="muted">
            Un intervento scritto dall’azienda resta «non verificato» e lo vede solo l’azienda.
          </p>
          <label htmlFor="pac-own-code">Codice</label>
          <input
            id="pac-own-code"
            maxLength={40}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <label htmlFor="pac-own-name">Nome</label>
          <input
            id="pac-own-name"
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <label htmlFor="pac-own-type">Tipo</label>
          <select
            id="pac-own-type"
            value={type}
            onChange={(e) => setType(e.target.value as PacInterventionType)}
          >
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {PAC_INTERVENTION_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
          <span className="actions">
            <button
              type="button"
              disabled={!code.trim() || !name.trim() || createOwn.isPending}
              onClick={() => createOwn.mutate()}
            >
              Scrivi e aggiungi
            </button>
            <button type="button" className="link" onClick={() => setOwn(false)}>
              Annulla
            </button>
          </span>
          {createOwn.isError && <Problem error={createOwn.error} />}
        </>
      )}
    </div>
  );
}

function StateChange({
  apiBase,
  documentsPath,
  campaign,
}: {
  apiBase: string;
  documentsPath: string | null;
  campaign: Campaign;
}) {
  const { api } = useSession();
  const refresh = useRefresh(apiBase);
  const [to, setTo] = useState<PacCampaignState | ''>('');
  const [reason, setReason] = useState('');
  const [documentId, setDocumentId] = useState('');
  const target = campaign.next.find((n) => n.state === to);
  // Fase 5E-1: the receipt of a package received by the delegate is a proof too.
  const packages = useQuery({
    queryKey: packagesKey(apiBase, campaign.id),
    queryFn: () => api<PacPackage[]>(`${apiBase}/campaigns/${campaign.id}/packages`),
    enabled: Boolean(target?.document),
  });
  const received = (packages.data ?? []).filter((p) => p.state === 'RECEIVED');
  const documents = useQuery({
    queryKey: ['pac-documents', documentsPath],
    queryFn: () => api<{ items: ArchiveDocument[] }>(`${documentsPath}?state=active&limit=100`),
    enabled: Boolean(target?.document && documentsPath),
    retry: false,
  });
  const move = useMutation({
    mutationFn: () =>
      api(`${apiBase}/campaigns/${campaign.id}/state`, {
        method: 'POST',
        body: {
          to,
          reason: reason.trim() || null,
          ...(target?.document
            ? documentId.startsWith('pkg:')
              ? { packageId: documentId.slice(4) }
              : { documentId }
            : {}),
        },
      }),
    onSuccess: async () => {
      setTo('');
      setReason('');
      setDocumentId('');
      await refresh();
    },
  });
  const ready =
    Boolean(target) && (!target?.reason || reason.trim()) && (!target?.document || documentId);
  return (
    <section aria-labelledby="pac-state">
      <h3 id="pac-state">Stato della campagna</h3>
      <div className="actions" role="group" aria-label="Prossimo stato">
        {campaign.next.map((n) => (
          <button
            key={n.state}
            type="button"
            className={to === n.state ? undefined : 'secondary'}
            aria-pressed={to === n.state}
            onClick={() => setTo(n.state)}
          >
            {n.label}
          </button>
        ))}
      </div>
      {target && (
        <form
          className="card form"
          onSubmit={(e) => {
            e.preventDefault();
            move.mutate();
          }}
        >
          {target.document &&
            (documentsPath || received.length > 0 ? (
              <>
                <label htmlFor="pac-delivery">Ricevuta della consegna</label>
                <select
                  id="pac-delivery"
                  value={documentId}
                  onChange={(e) => setDocumentId(e.target.value)}
                >
                  <option value="">Scegli…</option>
                  {received.length > 0 && (
                    <optgroup label="Pacchetti ricevuti in SinfonIA">
                      {received.map((p) => (
                        <option key={p.id} value={`pkg:${p.id}`}>
                          Ricevuto da {p.recipient}
                          {p.receivedAt ? ` il ${italianDate(p.receivedAt.slice(0, 10))}` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {(documents.data?.items ?? []).length > 0 && (
                    <optgroup label="Documenti dell’archivio">
                      {(documents.data?.items ?? []).map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {documents.isError && <Problem error={documents.error} />}
              </>
            ) : (
              <p className="error" role="alert">
                Per segnare la consegna serve l’archivio dei documenti, che qui non è raggiungibile.
              </p>
            ))}
          <label htmlFor="pac-reason">
            {target.reason ? 'Motivo (obbligatorio)' : 'Motivo (facoltativo)'}
          </label>
          <textarea
            id="pac-reason"
            rows={2}
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={!ready || move.isPending}>
              Passa a «{target.label}»
            </button>
          </span>
          {move.isError && <Problem error={move.error} />}
        </form>
      )}
    </section>
  );
}

function History({ campaign }: { campaign: Campaign }) {
  return (
    <section aria-labelledby="pac-history">
      <h3 id="pac-history">Storico degli stati</h3>
      <ul className="plain">
        {campaign.events.map((e) => (
          <li key={e.id}>
            {italianDate(e.createdAt.slice(0, 10))}:{' '}
            {e.fromState ? `${PAC_STATE_LABELS[e.fromState]} → ` : 'creata, '}
            {PAC_STATE_LABELS[e.toState]}
            {e.changedBy ? ` · ${e.changedBy}` : ''}
            {e.byDelegation ? ' (tramite delega)' : ''}
            {e.reason ? ` · «${e.reason}»` : ''}
          </li>
        ))}
      </ul>
    </section>
  );
}

// --- the console ---------------------------------------------------------------------------------

const EMPTY_INTERVENTION = {
  code: '',
  name: '',
  type: 'DIRECT_PAYMENT' as PacInterventionType,
  fromYear: '',
  toYear: '',
  sourceUrl: '',
  notes: '',
};

const yearOrNull = (v: string) => (v.trim() ? Number(v.trim()) : null);

/** Fase 5A: the catalog of the interventions of the CAP, kept by the platform. */
export function PlatformPacInterventionsPage() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [archived, setArchived] = useState(false);
  const [form, setForm] = useState(EMPTY_INTERVENTION);
  const [editing, setEditing] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['platform-pac', archived],
    queryFn: () => api<PacIntervention[]>(`/platform/pac-interventions?archived=${archived}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['platform-pac'] });
  const save = useMutation({
    mutationFn: () =>
      api(editing ? `/platform/pac-interventions/${editing}` : '/platform/pac-interventions', {
        method: editing ? 'PATCH' : 'POST',
        body: {
          code: form.code,
          name: form.name,
          type: form.type,
          fromYear: yearOrNull(form.fromYear),
          toYear: yearOrNull(form.toYear),
          sourceUrl: form.sourceUrl.trim() || null,
          notes: form.notes.trim() || null,
        },
      }),
    onSuccess: async () => {
      setForm(EMPTY_INTERVENTION);
      setEditing(null);
      await refresh();
    },
  });
  const verify = useMutation({
    mutationFn: (id: string) =>
      api('/platform/pac-interventions/verify', { method: 'POST', body: { ids: [id] } }),
    onSuccess: refresh,
  });
  const archive = useMutation({
    mutationFn: (id: string) =>
      api(`/platform/pac-interventions/${id}/archive`, { method: 'POST' }),
    onSuccess: refresh,
  });
  const set = (key: keyof typeof EMPTY_INTERVENTION, value: string) =>
    setForm((f) => ({ ...f, [key]: value }));
  const rows = list.data ?? [];
  return (
    <>
      <h1>Interventi PAC</h1>
      <p className="muted">
        Il catalogo degli interventi che le aziende scelgono nelle loro campagne. Ogni voce nasce
        «non verificata»: verificala dopo averla controllata sulla fonte ufficiale. Ogni modifica la
        rende di nuovo non verificata.
      </p>
      <label className="check">
        <input type="checkbox" checked={archived} onChange={() => setArchived((a) => !a)} />
        Mostra gli archiviati
      </label>
      {list.isError && <Problem error={list.error} />}
      {list.isSuccess && rows.length === 0 && <p className="muted">Nessun intervento.</p>}
      <ul className="list cards">
        {rows.map((i) => (
          <li key={i.id} className="card">
            <p>
              <strong>
                {i.code} · {i.name}
              </strong>{' '}
              <span className={`badge ${i.verified ? '' : 'warn'}`}>
                {i.verified ? 'verificato' : 'non verificato'}
              </span>
            </p>
            <p className="muted">
              {i.typeLabel} · {yearsText(i)}
              {i.sourceUrl ? (
                <>
                  {' · '}
                  <a href={i.sourceUrl} target="_blank" rel="noreferrer">
                    fonte
                  </a>
                </>
              ) : (
                ' · fonte da indicare'
              )}
            </p>
            {!i.archivedAt && (
              <span className="actions">
                {!i.verified && (
                  <button
                    type="button"
                    disabled={verify.isPending}
                    onClick={() => verify.mutate(i.id)}
                  >
                    Segna verificato {i.code}
                  </button>
                )}
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setEditing(i.id);
                    setForm({
                      code: i.code,
                      name: i.name,
                      type: i.type,
                      fromYear: i.fromYear ? String(i.fromYear) : '',
                      toYear: i.toYear ? String(i.toYear) : '',
                      sourceUrl: i.sourceUrl ?? '',
                      notes: i.notes ?? '',
                    });
                  }}
                >
                  Modifica {i.code}
                </button>
                <button
                  type="button"
                  className="link"
                  disabled={archive.isPending}
                  onClick={() => archive.mutate(i.id)}
                >
                  Archivia {i.code}
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {verify.isError && <Problem error={verify.error} />}
      {archive.isError && <Problem error={archive.error} />}
      <form
        className="card form"
        aria-labelledby="pac-int-title"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <h2 id="pac-int-title">{editing ? 'Modifica l’intervento' : 'Nuovo intervento'}</h2>
        <label htmlFor="pac-int-code">Codice</label>
        <input
          id="pac-int-code"
          maxLength={40}
          value={form.code}
          onChange={(e) => set('code', e.target.value)}
        />
        <label htmlFor="pac-int-name">Nome</label>
        <input
          id="pac-int-name"
          maxLength={200}
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
        />
        <label htmlFor="pac-int-type">Tipo</label>
        <select id="pac-int-type" value={form.type} onChange={(e) => set('type', e.target.value)}>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {PAC_INTERVENTION_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <label htmlFor="pac-int-from">Dalla campagna (facoltativo)</label>
        <input
          id="pac-int-from"
          inputMode="numeric"
          maxLength={4}
          value={form.fromYear}
          onChange={(e) => set('fromYear', e.target.value)}
        />
        <label htmlFor="pac-int-to">Alla campagna (facoltativo)</label>
        <input
          id="pac-int-to"
          inputMode="numeric"
          maxLength={4}
          value={form.toYear}
          onChange={(e) => set('toYear', e.target.value)}
        />
        <label htmlFor="pac-int-source">Fonte ufficiale (indirizzo web)</label>
        <input
          id="pac-int-source"
          maxLength={500}
          placeholder="https://"
          value={form.sourceUrl}
          onChange={(e) => set('sourceUrl', e.target.value)}
        />
        <label htmlFor="pac-int-notes">Note</label>
        <textarea
          id="pac-int-notes"
          rows={2}
          maxLength={1000}
          value={form.notes}
          onChange={(e) => set('notes', e.target.value)}
        />
        <span className="actions">
          <button type="submit" disabled={!form.code.trim() || !form.name.trim() || save.isPending}>
            {editing ? 'Salva le modifiche' : 'Aggiungi l’intervento'}
          </button>
          {editing && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setEditing(null);
                setForm(EMPTY_INTERVENTION);
              }}
            >
              Annulla
            </button>
          )}
        </span>
        {save.isError && <Problem error={save.error} />}
      </form>
    </>
  );
}
