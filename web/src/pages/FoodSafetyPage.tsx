import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { allowsAll, type Me } from '../api/client';
import {
  describeFoodSafetyError,
  limitText,
  PLAN_STATE_LABELS,
  type FoodEstablishment,
  type FoodPlan,
  type FoodPoint,
  type FoodPointEvent,
  type FoodPointFrequency,
  type FoodPointKind,
  type FoodSafetyOverview,
} from '../api/foodSafety';
import { italianDate } from '../api/land';
import { SignButton } from '../components/SignButton';
import { useSession } from '../session/session';

import { FoodScopeContext, useFoodScope, type FoodSafetyScope } from './food-safety-scope';
import { LotsTab } from './FoodLotsTab';
import { RecallsTab } from './FoodRecallsTab';
import { FoodExportsTab, NonConformitiesTab, ReadingsTab } from './FoodSafetyRecords';

import type { ReceivedGrant } from '../api/delegations';
import type { ArchiveDocument } from '../api/documents';
import type { FoodRecallStart } from '../api/foodRecalls';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7C-1 (AGR-07): food safety and self-control. SinfonIA keeps the plants, the plan as its
 * responsible approved it (never written by SinfonIA) and the control points with the limits the
 * responsible wrote. A delegation that covers «HACCP» opens the same page for a CAA or consultant.
 */

type Scope = FoodSafetyScope;
const ScopeContext = FoodScopeContext;
const useScope = useFoodScope;

type Tab =
  'establishments' | 'plan' | 'points' | 'readings' | 'nc' | 'lots' | 'recalls' | 'exports';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'establishments', label: 'Stabilimenti' },
  { id: 'plan', label: 'Piano di autocontrollo' },
  { id: 'points', label: 'Punti di controllo' },
  { id: 'readings', label: 'Rilevazioni' },
  { id: 'nc', label: 'Non conformità' },
  { id: 'lots', label: 'Lotti' },
  { id: 'recalls', label: 'Richiami' },
  { id: 'exports', label: 'Registri ed export' },
];

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeFoodSafetyError(error)}
    </p>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  const { base } = useScope();
  return () => qc.invalidateQueries({ queryKey: ['food-safety', base] });
}

const orNull = (v: string) => v.trim() || null;

export function FoodSafetyPage({ me }: { me: Me }) {
  const scope = useScope();
  const { api } = useSession();
  // A delegate writes with UPDATE in the delegation; in the company, who manages all of it.
  const canManage = scope.delegatedFor ? scope.canManage : allowsAll(me, 'food_safety.manage');
  const canExport = scope.delegatedFor ? scope.canExport : allowsAll(me, 'food_safety.export');
  const [chosen, setTab] = useState<Tab | null>(null);
  const [selected, setSelected] = useState('');
  const [recallStart, setRecallStart] = useState<FoodRecallStart | null>(null);
  const overview = useQuery({
    queryKey: ['food-safety', scope.base, 'overview'],
    queryFn: () => api<FoodSafetyOverview>(scope.base),
  });
  const docs = useQuery({
    queryKey: ['food-safety', scope.base, 'documents', scope.archive],
    queryFn: () =>
      api<{ items: ArchiveDocument[] }>(`${scope.archive ?? ''}?state=active&limit=100`),
    enabled: canManage && scope.archive !== null,
    retry: false,
  });
  const archive = docs.isSuccess ? docs.data.items : null;
  const data = overview.data;
  const active = data?.establishments.filter((e) => !e.archivedAt) ?? [];
  const current = active.find((e) => e.id === selected) ?? active[0] ?? null;
  // Fase 7C-2: who only records readings starts from them; the others from the plants.
  const tab: Tab = chosen ?? (data && !data.access.canManage ? 'readings' : 'establishments');
  // A member sees the readings of their points, not the registers (nor the recalls) of the company.
  const tabs = TABS.filter(
    (t) => (t.id !== 'exports' && t.id !== 'recalls') || (data?.access.seesAll ?? true),
  );

  return (
    <ScopeContext.Provider value={{ ...scope, canManage, canExport }}>
      {scope.delegatedFor && (
        <p>
          <Link to="/deleghe">← Deleghe</Link>
        </p>
      )}
      <h1>HACCP e autocontrollo{scope.delegatedFor ? ` per ${scope.delegatedFor}` : ''}</h1>
      <p className="muted">
        {data?.limits ??
          'SinfonIA registra il piano approvato dal responsabile e i limiti che ha scritto.'}
      </p>
      <div className="actions section-tabs" role="group" aria-label="Sezioni HACCP">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={tab === t.id ? undefined : 'secondary'}
            aria-pressed={tab === t.id}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {overview.isError && <Problem error={overview.error} />}
      {data && tab === 'establishments' && <EstablishmentsTab data={data} />}
      {data && tab !== 'establishments' && active.length === 0 && (
        <p className="muted">Aggiungi prima uno stabilimento.</p>
      )}
      {data && tab !== 'establishments' && current && (
        <>
          {active.length > 1 && (
            <label>
              Stabilimento
              <select value={current.id} onChange={(e) => setSelected(e.target.value)}>
                {active.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tab === 'plan' && <PlanTab est={current} archive={archive} />}
          {tab === 'points' && <PointsTab est={current} data={data} />}
          {tab === 'readings' && <ReadingsTab est={current} data={data} archive={archive} />}
          {tab === 'nc' && <NonConformitiesTab est={current} data={data} />}
          {tab === 'lots' && (
            <LotsTab
              est={current}
              seesAll={data.access.seesAll}
              archive={archive}
              onRecall={(start) => {
                setRecallStart(start);
                setTab('recalls');
              }}
            />
          )}
          {tab === 'recalls' && (
            <RecallsTab
              archive={archive}
              start={recallStart}
              onStarted={() => setRecallStart(null)}
            />
          )}
          {tab === 'exports' && <FoodExportsTab est={current} />}
        </>
      )}
    </ScopeContext.Provider>
  );
}

// --- plants --------------------------------------------------------------------------------------

type EstForm = {
  name: string;
  address: string;
  municipality: string;
  province: string;
  registrationNumber: string;
  approvalNumber: string;
  activities: string[];
  notes: string;
};

const emptyEst: EstForm = {
  name: '',
  address: '',
  municipality: '',
  province: '',
  registrationNumber: '',
  approvalNumber: '',
  activities: [],
  notes: '',
};

function estForm(e: FoodEstablishment): EstForm {
  return {
    name: e.name,
    address: e.address ?? '',
    municipality: e.municipality ?? '',
    province: e.province ?? '',
    registrationNumber: e.registrationNumber ?? '',
    approvalNumber: e.approvalNumber ?? '',
    activities: e.activities,
    notes: e.notes ?? '',
  };
}

function EstablishmentsTab({ data }: { data: FoodSafetyOverview }) {
  const { base, canManage } = useScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<EstForm>(emptyEst);
  const labels = new Map(data.catalog.activities.map((a) => [a.value, a.label]));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name,
        address: orNull(form.address),
        municipality: orNull(form.municipality),
        province: orNull(form.province),
        registrationNumber: orNull(form.registrationNumber),
        approvalNumber: orNull(form.approvalNumber),
        activities: form.activities,
        notes: orNull(form.notes),
      };
      return editing && editing !== 'new'
        ? api(`${base}/establishments/${editing}`, { method: 'PUT', body })
        : api(`${base}/establishments`, { method: 'POST', body });
    },
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) =>
      api(`${base}/establishments/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const set = (k: keyof EstForm) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const toggle = (v: string) =>
    setForm((f) => ({
      ...f,
      activities: f.activities.includes(v)
        ? f.activities.filter((a) => a !== v)
        : [...f.activities, v],
    }));

  return (
    <section>
      <h2>Stabilimenti</h2>
      {data.establishments.length === 0 && (
        <p className="muted">Nessuno stabilimento: aggiungi dove produci, conservi o vendi.</p>
      )}
      {data.establishments.map((e) => (
        <article key={e.id} className="card">
          <h3>
            {e.name} {e.archivedAt && <span className="badge">Archiviato</span>}
          </h3>
          <p className="muted">
            {[e.address, e.municipality, e.province].filter(Boolean).join(', ') || '—'}
          </p>
          <p>
            Registrazione: {e.registrationNumber ?? '—'}
            {e.approvalNumber && ` · Riconoscimento CE: ${e.approvalNumber}`}
          </p>
          {e.activities.length > 0 && (
            <p className="muted">{e.activities.map((a) => labels.get(a) ?? a).join(' · ')}</p>
          )}
          {e.warnings.length > 0 && (
            <ul>
              {e.warnings.map((w) => (
                <li key={w} className="warn">
                  {w}
                </li>
              ))}
            </ul>
          )}
          {canManage && !e.archivedAt && (
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setForm(estForm(e));
                  setEditing(e.id);
                }}
              >
                Modifica
              </button>
              <button
                type="button"
                className="secondary"
                disabled={archive.isPending}
                onClick={() => archive.mutate(e.id)}
              >
                Archivia
              </button>
            </div>
          )}
        </article>
      ))}
      {archive.isError && <Problem error={archive.error} />}
      {canManage && editing === null && (
        <button
          type="button"
          onClick={() => {
            setForm(emptyEst);
            setEditing('new');
          }}
        >
          Aggiungi stabilimento
        </button>
      )}
      {canManage && editing !== null && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <h3>{editing === 'new' ? 'Nuovo stabilimento' : 'Modifica stabilimento'}</h3>
          <label>
            Nome
            <input value={form.name} onChange={set('name')} required maxLength={120} />
          </label>
          <label>
            Indirizzo
            <input value={form.address} onChange={set('address')} maxLength={200} />
          </label>
          <label>
            Comune
            <input value={form.municipality} onChange={set('municipality')} maxLength={100} />
          </label>
          <label>
            Provincia (sigla)
            <input value={form.province} onChange={set('province')} maxLength={2} />
          </label>
          <label>
            Numero di registrazione (notifica sanitaria)
            <input
              value={form.registrationNumber}
              onChange={set('registrationNumber')}
              maxLength={60}
            />
          </label>
          <label>
            Numero di riconoscimento CE (solo se previsto)
            <input value={form.approvalNumber} onChange={set('approvalNumber')} maxLength={60} />
          </label>
          <fieldset>
            <legend>Attività svolte</legend>
            {data.catalog.activities.map((a) => (
              <label key={a.value} className="check">
                <input
                  type="checkbox"
                  checked={form.activities.includes(a.value)}
                  onChange={() => toggle(a.value)}
                />
                {a.label}
              </label>
            ))}
          </fieldset>
          <label>
            Note
            <textarea value={form.notes} onChange={set('notes')} maxLength={2000} />
          </label>
          {save.isError && <Problem error={save.error} />}
          <div className="actions">
            <button type="submit" disabled={save.isPending}>
              Salva
            </button>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>
              Annulla
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

// --- the self-control plan -----------------------------------------------------------------------

function PlanSummary({ plan }: { plan: FoodPlan }) {
  const { docLink } = useScope();
  return (
    <dl>
      <dt>Versione</dt>
      <dd>
        {plan.version} · {PLAN_STATE_LABELS[plan.state]}
      </dd>
      <dt>Documento</dt>
      <dd>
        {plan.document ? <Link to={docLink(plan.document.id)}>{plan.document.title}</Link> : '—'}
      </dd>
      <dt>Responsabile</dt>
      <dd>
        {plan.responsibleName ?? '—'}
        {plan.responsibleRole && ` (${plan.responsibleRole})`}
      </dd>
      <dt>Approvato il</dt>
      <dd>{plan.approvedOn ? italianDate(plan.approvedOn) : '—'}</dd>
      <dt>Prossima revisione</dt>
      <dd>{plan.reviewDueOn ? italianDate(plan.reviewDueOn) : '—'}</dd>
      {plan.notes && (
        <>
          <dt>Note</dt>
          <dd>{plan.notes}</dd>
        </>
      )}
    </dl>
  );
}

function PlanTab({ est, archive }: { est: FoodEstablishment; archive: ArchiveDocument[] | null }) {
  const { base, canManage } = useScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const draft = est.draftPlan;
  const [form, setForm] = useState({
    documentId: draft?.document?.id ?? '',
    responsibleName: draft?.responsibleName ?? '',
    responsibleRole: draft?.responsibleRole ?? '',
    approvedOn: draft?.approvedOn ?? '',
    reviewDueOn: draft?.reviewDueOn ?? '',
    notes: draft?.notes ?? '',
  });
  const [formOf, setFormOf] = useState(draft?.id ?? null);
  if ((draft?.id ?? null) !== formOf) {
    setFormOf(draft?.id ?? null);
    setForm({
      documentId: draft?.document?.id ?? '',
      responsibleName: draft?.responsibleName ?? '',
      responsibleRole: draft?.responsibleRole ?? '',
      approvedOn: draft?.approvedOn ?? '',
      reviewDueOn: draft?.reviewDueOn ?? '',
      notes: draft?.notes ?? '',
    });
  }
  const body = {
    documentId: form.documentId || null,
    responsibleName: orNull(form.responsibleName),
    responsibleRole: orNull(form.responsibleRole),
    approvedOn: form.approvedOn || null,
    reviewDueOn: form.reviewDueOn || null,
    notes: orNull(form.notes),
  };
  const create = useMutation({
    mutationFn: () => api(`${base}/establishments/${est.id}/plans`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const save = useMutation({
    mutationFn: () => api(`${base}/plans/${draft?.id ?? ''}`, { method: 'PUT', body }),
    onSuccess: refresh,
  });
  const approve = useMutation({
    mutationFn: async () => {
      await api(`${base}/plans/${draft?.id ?? ''}`, { method: 'PUT', body });
      return api(`${base}/plans/${draft?.id ?? ''}/approve`, { method: 'POST', body: {} });
    },
    onSuccess: refresh,
  });
  const discard = useMutation({
    mutationFn: () => api(`${base}/plans/${draft?.id ?? ''}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const older = est.plans.filter((p) => p.state === 'SUPERSEDED');

  return (
    <section>
      <h2>Piano di autocontrollo – {est.name}</h2>
      <p className="muted">
        Il piano lo scrive e lo approva il responsabile dell’autocontrollo: qui si registra il
        documento approvato, chi l’ha approvato e quando. Un piano registrato non si modifica: si
        prepara una nuova versione.
      </p>
      <h3>In vigore</h3>
      {est.currentPlan ? (
        <PlanSummary plan={est.currentPlan} />
      ) : (
        <p className="muted">Nessun piano approvato registrato.</p>
      )}
      {canManage && !draft && (
        <button type="button" disabled={create.isPending} onClick={() => create.mutate()}>
          {est.currentPlan ? 'Prepara una nuova versione' : 'Registra il piano'}
        </button>
      )}
      {create.isError && <Problem error={create.error} />}
      {draft && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <h3>Bozza – versione {draft.version}</h3>
          {archive !== null ? (
            <label>
              Documento del piano (dall’archivio)
              <select value={form.documentId} onChange={set('documentId')} disabled={!canManage}>
                <option value="">— nessuno —</option>
                {archive.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">
              L’archivio dei documenti non è raggiungibile: il documento del piano lo collega
              l’azienda.
            </p>
          )}
          <label>
            Responsabile (nome e cognome)
            <input
              value={form.responsibleName}
              onChange={set('responsibleName')}
              maxLength={120}
              disabled={!canManage}
            />
          </label>
          <label>
            Ruolo del responsabile
            <input
              value={form.responsibleRole}
              onChange={set('responsibleRole')}
              maxLength={120}
              placeholder="es. titolare, responsabile qualità, consulente incaricato"
              disabled={!canManage}
            />
          </label>
          <label>
            Data di approvazione
            <input
              type="date"
              value={form.approvedOn}
              onChange={set('approvedOn')}
              disabled={!canManage}
            />
          </label>
          <label>
            Prossima revisione (scadenza interna)
            <input
              type="date"
              value={form.reviewDueOn}
              onChange={set('reviewDueOn')}
              disabled={!canManage}
            />
          </label>
          <label>
            Note
            <textarea
              value={form.notes}
              onChange={set('notes')}
              maxLength={2000}
              disabled={!canManage}
            />
          </label>
          {[save, approve, discard].map((m, i) => m.isError && <Problem key={i} error={m.error} />)}
          {canManage && (
            <div className="actions">
              <button type="submit" className="secondary" disabled={save.isPending}>
                Salva la bozza
              </button>
              <button type="button" disabled={approve.isPending} onClick={() => approve.mutate()}>
                Registra l’approvazione
              </button>
              <button
                type="button"
                className="secondary"
                disabled={discard.isPending}
                onClick={() => discard.mutate()}
              >
                Elimina la bozza
              </button>
            </div>
          )}
        </form>
      )}
      {older.length > 0 && (
        <details>
          <summary>Versioni precedenti ({older.length})</summary>
          {older.map((p) => (
            <PlanSummary key={p.id} plan={p} />
          ))}
        </details>
      )}
    </section>
  );
}

// --- control points ------------------------------------------------------------------------------

type PointForm = {
  code: string;
  name: string;
  kind: FoodPointKind;
  ccp: boolean;
  hazard: string;
  minValue: string;
  maxValue: string;
  unit: string;
  frequency: FoodPointFrequency;
  correctiveAction: string;
  assigneeId: string;
  notes: string;
  reason: string;
};

const emptyPoint: PointForm = {
  code: '',
  name: '',
  kind: 'TEMPERATURE',
  ccp: false,
  hazard: '',
  minValue: '',
  maxValue: '',
  unit: '',
  frequency: 'DAILY',
  correctiveAction: '',
  assigneeId: '',
  notes: '',
  reason: '',
};

function pointForm(p: FoodPoint): PointForm {
  return {
    code: p.code ?? '',
    name: p.name,
    kind: p.kind,
    ccp: p.ccp,
    hazard: p.hazard ?? '',
    minValue: p.minValue ?? '',
    maxValue: p.maxValue ?? '',
    unit: p.unit ?? '',
    frequency: p.frequency,
    correctiveAction: p.correctiveAction ?? '',
    assigneeId: p.assignee?.id ?? '',
    notes: p.notes ?? '',
    reason: '',
  };
}

function PointsTab({ est, data }: { est: FoodEstablishment; data: FoodSafetyOverview }) {
  const { base, canManage, delegatedFor } = useScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<PointForm>(emptyPoint);
  const [archiving, setArchiving] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState<string | null>(null);
  const { kinds, frequencies, examples } = data.catalog;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        establishmentId: est.id,
        code: orNull(form.code),
        name: form.name,
        kind: form.kind,
        ccp: form.ccp,
        hazard: orNull(form.hazard),
        minValue: orNull(form.minValue),
        maxValue: orNull(form.maxValue),
        unit: orNull(form.unit),
        frequency: form.frequency,
        correctiveAction: orNull(form.correctiveAction),
        ...(delegatedFor ? {} : { assigneeId: form.assigneeId || null }),
        notes: orNull(form.notes),
        reason: orNull(form.reason),
      };
      return editing && editing !== 'new'
        ? api(`${base}/points/${editing}`, { method: 'PUT', body })
        : api(`${base}/points`, { method: 'POST', body });
    },
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) =>
      api(`${base}/points/${id}/archive`, { method: 'POST', body: { reason } }),
    onSuccess: async () => {
      setArchiving(null);
      setReason('');
      await refresh();
    },
  });
  const set = (k: keyof PointForm) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const points = est.points.filter((p) => !p.archivedAt);
  const archived = est.points.filter((p) => p.archivedAt);

  return (
    <section>
      <h2>Punti di controllo – {est.name}</h2>
      <p className="muted">
        I punti e i loro limiti sono quelli scritti dal responsabile nel piano: SinfonIA non propone
        valori. Ogni modifica resta nello storico del punto.
      </p>
      {points.length === 0 ? (
        <p className="muted">Nessun punto di controllo.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Punto</th>
              <th>Tipo</th>
              <th>Limiti</th>
              <th>Frequenza</th>
              <th>Incaricato</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.id}>
                <td>
                  {p.code && `${p.code} · `}
                  {p.name} {p.ccp && <span className="badge">CCP</span>}
                  {p.hazard && <div className="muted">Pericolo: {p.hazard}</div>}
                  {p.correctiveAction && (
                    <div className="muted">Azione correttiva: {p.correctiveAction}</div>
                  )}
                </td>
                <td>{kinds[p.kind]}</td>
                <td>{limitText(p) ?? '—'}</td>
                <td>{frequencies[p.frequency]}</td>
                <td>{p.assignee?.label ?? '—'}</td>
                <td>
                  <div className="actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setHistory(history === p.id ? null : p.id)}
                    >
                      Storico
                    </button>
                    {canManage && (
                      <>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            setForm(pointForm(p));
                            setEditing(p.id);
                          }}
                        >
                          Modifica
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setArchiving(p.id)}
                        >
                          Archivia
                        </button>
                      </>
                    )}
                  </div>
                  {archiving === p.id && (
                    <form
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        archive.mutate(p.id);
                      }}
                    >
                      <label>
                        Motivo
                        <input
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          required
                          maxLength={2000}
                        />
                      </label>
                      {archive.isError && <Problem error={archive.error} />}
                      <button type="submit" disabled={archive.isPending}>
                        Conferma
                      </button>
                    </form>
                  )}
                  {history === p.id && <PointHistory id={p.id} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {archived.length > 0 && (
        <p className="muted">Punti archiviati: {archived.map((p) => p.name).join(', ')}</p>
      )}
      {canManage && editing === null && (
        <button
          type="button"
          onClick={() => {
            setForm(emptyPoint);
            setEditing('new');
          }}
        >
          Aggiungi punto di controllo
        </button>
      )}
      {canManage && editing !== null && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <h3>{editing === 'new' ? 'Nuovo punto di controllo' : 'Modifica punto di controllo'}</h3>
          <label>
            Nome
            <input
              value={form.name}
              onChange={set('name')}
              list="food-point-examples"
              required
              maxLength={160}
            />
            <datalist id="food-point-examples">
              {examples
                .filter((x) => x.kind === form.kind)
                .map((x) => (
                  <option key={x.name} value={x.name} />
                ))}
            </datalist>
          </label>
          <label>
            Codice (facoltativo)
            <input value={form.code} onChange={set('code')} maxLength={20} />
          </label>
          <label>
            Tipo
            <select value={form.kind} onChange={set('kind')}>
              {(Object.keys(kinds) as FoodPointKind[]).map((k) => (
                <option key={k} value={k}>
                  {kinds[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.ccp}
              onChange={() => setForm((f) => ({ ...f, ccp: !f.ccp }))}
            />
            Punto critico di controllo (CCP)
          </label>
          <label>
            Pericolo controllato
            <input value={form.hazard} onChange={set('hazard')} maxLength={500} />
          </label>
          <div className="sign-row">
            <label>
              Limite minimo (dal piano)
              <input value={form.minValue} onChange={set('minValue')} inputMode="decimal" />
            </label>
            {form.kind === 'TEMPERATURE' && (
              <SignButton
                label="Limite minimo sotto zero"
                value={form.minValue}
                onChange={(v) => setForm((f) => ({ ...f, minValue: v }))}
              />
            )}
          </div>
          <div className="sign-row">
            <label>
              Limite massimo (dal piano)
              <input value={form.maxValue} onChange={set('maxValue')} inputMode="decimal" />
            </label>
            {form.kind === 'TEMPERATURE' && (
              <SignButton
                label="Limite massimo sotto zero"
                value={form.maxValue}
                onChange={(v) => setForm((f) => ({ ...f, maxValue: v }))}
              />
            )}
          </div>
          <label>
            Unità
            <input
              value={form.unit}
              onChange={set('unit')}
              maxLength={20}
              placeholder={form.kind === 'TEMPERATURE' ? 'es. °C' : 'solo se c’è un limite'}
            />
          </label>
          <label>
            Frequenza
            <select value={form.frequency} onChange={set('frequency')}>
              {(Object.keys(frequencies) as FoodPointFrequency[]).map((k) => (
                <option key={k} value={k}>
                  {frequencies[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Azione correttiva prevista
            <textarea
              value={form.correctiveAction}
              onChange={set('correctiveAction')}
              maxLength={2000}
            />
          </label>
          {!delegatedFor && (
            <label>
              Incaricato del controllo
              <select value={form.assigneeId} onChange={set('assigneeId')}>
                <option value="">— nessuno —</option>
                {data.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Note
            <textarea value={form.notes} onChange={set('notes')} maxLength={2000} />
          </label>
          {editing !== 'new' && (
            <label>
              Motivo della modifica (obbligatorio se cambiano i limiti)
              <input value={form.reason} onChange={set('reason')} maxLength={2000} />
            </label>
          )}
          {save.isError && <Problem error={save.error} />}
          <div className="actions">
            <button type="submit" disabled={save.isPending}>
              Salva
            </button>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>
              Annulla
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

const EVENT_LABELS: Record<FoodPointEvent['eventType'], string> = {
  CREATED: 'Creato',
  UPDATED: 'Modificato',
  ARCHIVED: 'Archiviato',
};

function PointHistory({ id }: { id: string }) {
  const { base } = useScope();
  const { api } = useSession();
  const events = useQuery({
    queryKey: ['food-safety', base, 'history', id],
    queryFn: () => api<FoodPointEvent[]>(`${base}/points/${id}/history`),
  });
  if (events.isError) return <Problem error={events.error} />;
  if (!events.data) return <p className="muted">Carico lo storico…</p>;
  return (
    <ul>
      {events.data.map((e) => (
        <li key={e.version}>
          v{e.version} · {EVENT_LABELS[e.eventType]} il{' '}
          {new Date(e.createdAt).toLocaleString('it-IT', {
            dateStyle: 'short',
            timeStyle: 'short',
          })}
          {e.by && ` da ${e.by}`}
          {e.viaDelegation && ' (tramite delega)'}
          {e.reason && ` — ${e.reason}`}
        </li>
      ))}
    </ul>
  );
}

// --- through a delegation ------------------------------------------------------------------------

export function DelegatedFoodSafetyPage({ me }: { me: Me }) {
  const { grantId = '' } = useParams();
  const { api } = useSession();
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const grant = grants.data?.find((g) => g.id === grantId);
  if (grants.isError) return <Problem error={grants.error} />;
  if (!grants.data) return <p className="muted">Carico la delega…</p>;
  if (!grant?.foodSafety) {
    return (
      <>
        <p>
          <Link to="/deleghe">← Deleghe</Link>
        </p>
        <p className="muted">Questa delega non comprende HACCP e autocontrollo.</p>
      </>
    );
  }
  const scope: Scope = {
    base: `/grants/${grantId}/food-safety`,
    archive: grant.documents ? `/grants/${grantId}/documents` : null,
    docLink: (id) =>
      grant.documents ? `/deleghe/${grantId}/archivio/${id}` : `/deleghe/${grantId}/haccp`,
    canManage: grant.operations.includes('UPDATE'),
    canExport: grant.operations.includes('EXPORT'),
    delegatedFor: grant.grantor.name,
  };
  return (
    <ScopeContext.Provider value={scope}>
      <FoodSafetyPage me={me} />
    </ScopeContext.Provider>
  );
}
