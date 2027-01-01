import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';

import { allowsAll, type Me } from '../api/client';
import {
  dayLabel,
  describeExciseError,
  meterLabel,
  quarterLabel,
  shiftQuarter,
  VEHICLE_KIND_LABELS,
  type ExciseOverview,
  type Vehicle,
  type VehicleKind,
} from '../api/excise';
import { NETWORK_TYPES } from '../api/organization';
import { useSession } from '../session/session';

import { ExciseCompanies } from './ExciseCompanies';
import { InvoicesTab } from './ExciseInvoices';
import { RefundTab } from './ExciseRefund';

import type { ReceivedGrant } from '../api/delegations';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase ART-A1-2b (ART-32): the refund of the excise on commercial diesel, for a haulier. The
 * vehicles with their possession and whether they count, and the km of the quarter. A delegation
 * that covers «Rimborso accise» opens the same page for the association (UPDATE to write).
 */

type Scope = { base: string; delegatedFor: string | null; canManage: boolean };
type Tab = 'vehicles' | 'km' | 'invoices' | 'refund';

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeExciseError(error)}
    </p>
  );
}

const orNull = (v: string): string | null => v.trim() || null;

export function ExcisePage({ me }: { me: Me }) {
  // An association works on the companies that delegated it, not on vehicles of its own.
  const type = me.organizations.find((o) => o.orgId === me.current.orgId)?.type;
  if (type !== undefined && NETWORK_TYPES.includes(type)) return <ExciseCompanies />;
  return (
    <ExciseContent
      scope={{
        base: '/excise',
        delegatedFor: null,
        canManage: allowsAll(me, 'excise_refund.manage'),
      }}
    />
  );
}

export function DelegatedExcisePage() {
  const { grantId = '' } = useParams();
  const { api } = useSession();
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const grant = grants.data?.find((g) => g.id === grantId);
  if (grants.isError) return <Problem error={grants.error} />;
  if (!grants.data) return <p className="muted">Carico la delega…</p>;
  if (!grant?.excise) {
    return (
      <>
        <p>
          <Link to="/deleghe">← Deleghe</Link>
        </p>
        <p className="muted">
          {grant
            ? 'Questa delega non comprende il rimborso accise.'
            : 'Questa organizzazione non ha ricevuto questa delega: il rimborso accise della tua impresa è in «Rimborso accise gasolio».'}
        </p>
      </>
    );
  }
  return (
    <ExciseContent
      scope={{
        base: `/grants/${grantId}/excise`,
        delegatedFor: grant.grantor.name,
        canManage: grant.operations.includes('UPDATE'),
      }}
    />
  );
}

function ExciseContent({ scope }: { scope: Scope }) {
  const { api } = useSession();
  const [tab, setTab] = useState<Tab>('vehicles');
  const [quarter, setQuarter] = useState<string | null>(null);
  const [archived, setArchived] = useState(false);
  const [invoice, setInvoice] = useState<string | null>(null);
  const overview = useQuery({
    queryKey: ['excise', scope.base, quarter, archived],
    queryFn: () => {
      const qs = new URLSearchParams({
        ...(quarter ? { quarter } : {}),
        ...(archived ? { archived: 'true' } : {}),
      }).toString();
      return api<ExciseOverview>(`${scope.base}${qs ? `?${qs}` : ''}`);
    },
  });
  const data = overview.data;
  const canManage = scope.canManage && (data?.canManage ?? true);
  return (
    <>
      {scope.delegatedFor && (
        <p>
          <Link to="/deleghe">← Deleghe</Link>
        </p>
      )}
      <h1>Rimborso accise gasolio{scope.delegatedFor ? ` per ${scope.delegatedFor}` : ''}</h1>
      <p className="muted">
        Mezzi, km, fatture del gasolio e rimborso del trimestre per l’accisa sul gasolio
        commerciale. Contano i mezzi di classe Euro 5 o superiore e di almeno 7,5 tonnellate;
        l’ufficio può decidere diversamente, con il motivo. La dichiarazione del trimestre si
        approva nella scheda del rimborso.
      </p>
      <div className="actions" role="tablist" aria-label="Sezioni del rimborso accise">
        {(
          [
            ['vehicles', 'Mezzi'],
            ['km', 'Km del trimestre'],
            ['invoices', 'Fatture'],
            ['refund', 'Rimborso del trimestre'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? undefined : 'secondary'}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {overview.isError && <Problem error={overview.error} />}
      {!data && !overview.isError && <p className="muted">Carico…</p>}
      {data && tab === 'vehicles' && (
        <VehiclesTab
          scope={scope}
          data={data}
          canManage={canManage}
          archived={archived}
          setArchived={setArchived}
        />
      )}
      {data && tab === 'km' && (
        <KmTab scope={scope} data={data} canManage={canManage} setQuarter={setQuarter} />
      )}
      {data && tab === 'invoices' && (
        <InvoicesTab base={scope.base} canManage={canManage} openId={invoice} onOpen={setInvoice} />
      )}
      {data && tab === 'refund' && (
        <RefundTab
          base={scope.base}
          quarter={data.quarter}
          setQuarter={setQuarter}
          onOpenInvoice={(id) => {
            setInvoice(id);
            setTab('invoices');
          }}
        />
      )}
    </>
  );
}

function useRefresh(scope: Scope) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['excise', scope.base] });
}

// --- vehicles --------------------------------------------------------------------------------------

type VehicleForm = {
  plate: string;
  kind: VehicleKind;
  euroClass: string;
  maxMassKg: string;
  special: boolean;
  notes: string;
};

const EMPTY_VEHICLE: VehicleForm = {
  plate: '',
  kind: 'TRACTOR',
  euroClass: '',
  maxMassKg: '',
  special: false,
  notes: '',
};

const vehicleBody = (f: VehicleForm) => ({
  plate: f.plate,
  kind: f.kind,
  euroClass: orNull(f.euroClass),
  maxMassKg: orNull(f.maxMassKg),
  special: f.special || f.kind === 'SPECIAL_TRAILER',
  notes: orNull(f.notes),
});

function VehicleFields({
  form,
  setForm,
  idPrefix,
}: {
  form: VehicleForm;
  setForm: (f: VehicleForm) => void;
  idPrefix: string;
}) {
  return (
    <>
      <label htmlFor={`${idPrefix}-plate`}>Targa</label>
      <input
        id={`${idPrefix}-plate`}
        value={form.plate}
        maxLength={20}
        onChange={(e) => setForm({ ...form, plate: e.target.value })}
      />
      <label htmlFor={`${idPrefix}-kind`}>Tipo</label>
      <select
        id={`${idPrefix}-kind`}
        value={form.kind}
        onChange={(e) => setForm({ ...form, kind: e.target.value as VehicleKind })}
      >
        {(Object.keys(VEHICLE_KIND_LABELS) as VehicleKind[]).map((k) => (
          <option key={k} value={k}>
            {VEHICLE_KIND_LABELS[k]}
          </option>
        ))}
      </select>
      <label htmlFor={`${idPrefix}-euro`}>Classe Euro</label>
      <input
        id={`${idPrefix}-euro`}
        inputMode="numeric"
        value={form.euroClass}
        maxLength={1}
        onChange={(e) => setForm({ ...form, euroClass: e.target.value })}
      />
      <label htmlFor={`${idPrefix}-mass`}>Massa complessiva (kg)</label>
      <input
        id={`${idPrefix}-mass`}
        inputMode="numeric"
        value={form.maxMassKg}
        maxLength={7}
        onChange={(e) => setForm({ ...form, maxMassKg: e.target.value })}
      />
      <label className="check">
        <input
          type="checkbox"
          checked={form.special || form.kind === 'SPECIAL_TRAILER'}
          disabled={form.kind === 'SPECIAL_TRAILER'}
          onChange={(e) => setForm({ ...form, special: e.target.checked })}
        />{' '}
        Mezzo speciale con motore e serbatoio propri (ore invece dei km)
      </label>
      <label htmlFor={`${idPrefix}-notes`}>Note</label>
      <textarea
        id={`${idPrefix}-notes`}
        value={form.notes}
        maxLength={2000}
        onChange={(e) => setForm({ ...form, notes: e.target.value })}
      />
    </>
  );
}

function VehiclesTab({
  scope,
  data,
  canManage,
  archived,
  setArchived,
}: {
  scope: Scope;
  data: ExciseOverview;
  canManage: boolean;
  archived: boolean;
  setArchived: (v: boolean) => void;
}) {
  const { api } = useSession();
  const refresh = useRefresh(scope);
  const [form, setForm] = useState<VehicleForm>(EMPTY_VEHICLE);
  const [open, setOpen] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api(`${scope.base}/vehicles`, { method: 'POST', body: vehicleBody(form) }),
    onSuccess: async () => {
      setForm(EMPTY_VEHICLE);
      await refresh();
    },
  });
  const selected = data.vehicles.find((v) => v.id === open) ?? null;
  return (
    <>
      {data.vehicles.length === 0 && <p className="muted">Nessun mezzo inserito.</p>}
      {data.vehicles.length > 0 && (
        <table className="list cards" aria-label="Mezzi">
          <thead>
            <tr>
              <th>Targa</th>
              <th>Tipo</th>
              <th>Euro</th>
              <th>Massa</th>
              <th>Conta per il rimborso?</th>
              <th>Stato</th>
            </tr>
          </thead>
          <tbody>
            {data.vehicles.map((v) => (
              <tr key={v.id}>
                <td data-label="Targa">
                  <button type="button" className="link" onClick={() => setOpen(v.id)}>
                    {v.plate}
                  </button>
                  {v.archived ? ' (archiviato)' : ''}
                </td>
                <td data-label="Tipo">{v.kindLabel}</td>
                <td data-label="Euro">{v.euroClass ?? '—'}</td>
                <td data-label="Massa">
                  {v.maxMassKg === null ? '—' : `${meterLabel(String(v.maxMassKg))} kg`}
                </td>
                <td data-label="Conta per il rimborso?">
                  {v.eligibilityState === 'OK' ? (
                    v.eligibilityText
                  ) : (
                    <strong>{v.eligibilityText}</strong>
                  )}
                </td>
                <td data-label="Stato">{v.statusLabel}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <label className="check">
        <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />{' '}
        Mostra anche gli archiviati
      </label>
      {selected && (
        <VehicleCard
          key={selected.id}
          scope={scope}
          vehicle={selected}
          canManage={canManage}
          onClose={() => setOpen(null)}
        />
      )}
      {canManage && (
        <form
          className="card form"
          aria-labelledby="new-vehicle-title"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <h2 id="new-vehicle-title">Nuovo mezzo</h2>
          <VehicleFields form={form} setForm={setForm} idPrefix="new-vehicle" />
          <span className="actions">
            <button type="submit" disabled={!form.plate.trim() || create.isPending}>
              Aggiungi il mezzo
            </button>
          </span>
          {create.isError && <Problem error={create.error} />}
        </form>
      )}
    </>
  );
}

function VehicleCard({
  scope,
  vehicle: v,
  canManage,
  onClose,
}: {
  scope: Scope;
  vehicle: Vehicle;
  canManage: boolean;
  onClose: () => void;
}) {
  const { api } = useSession();
  const refresh = useRefresh(scope);
  const [form, setForm] = useState<VehicleForm>({
    plate: v.plate,
    kind: v.kind,
    euroClass: v.euroClass === null ? '' : String(v.euroClass),
    maxMassKg: v.maxMassKg === null ? '' : String(v.maxMassKg),
    special: v.special,
    notes: v.notes ?? '',
  });
  const [period, setPeriod] = useState({ from: '', to: '', basis: '' });
  const [decision, setDecision] = useState<'' | 'ELIGIBLE' | 'EXCLUDED'>(v.eligibility ?? '');
  const [reason, setReason] = useState(v.eligibilityReason ?? '');
  const path = `${scope.base}/vehicles/${v.id}`;
  const call = useMutation({
    mutationFn: (req: { url: string; method: 'POST' | 'PUT' | 'DELETE'; body?: unknown }) =>
      api(req.url, { method: req.method, ...(req.body ? { body: req.body } : {}) }),
    onSuccess: refresh,
  });
  const write = canManage && !v.archived;
  return (
    <section className="card" aria-labelledby="vehicle-card-title">
      <h2 id="vehicle-card-title">Mezzo {v.plate}</h2>
      <p>
        {v.statusLabel}
        {v.confirmedAt ? ` il ${dayLabel(v.confirmedAt.slice(0, 10))}` : ''} · {v.eligibilityText}
        {v.eligibilityReason ? ` (${v.eligibilityReason})` : ''}
      </p>
      <h3>Periodi di possesso</h3>
      {v.possession.length === 0 ? (
        <p className="muted">Nessun periodo: vale per tutto il trimestre.</p>
      ) : (
        <ul>
          {v.possession.map((p) => (
            <li key={p.id}>
              dal {dayLabel(p.from)} {p.to ? `al ${dayLabel(p.to)}` : 'a oggi'}
              {p.basis ? ` · ${p.basis}` : ''}{' '}
              {write && (
                <button
                  type="button"
                  className="secondary"
                  disabled={call.isPending}
                  onClick={() =>
                    call.mutate({ url: `${path}/possession/${p.id}`, method: 'DELETE' })
                  }
                >
                  Togli
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {write && (
        <form
          className="form"
          aria-label="Nuovo periodo di possesso"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            call.mutate(
              {
                url: `${path}/possession`,
                method: 'POST',
                body: { from: period.from, to: orNull(period.to), basis: orNull(period.basis) },
              },
              { onSuccess: () => setPeriod({ from: '', to: '', basis: '' }) },
            );
          }}
        >
          <label htmlFor="period-from">Dal</label>
          <input
            id="period-from"
            type="date"
            value={period.from}
            onChange={(e) => setPeriod({ ...period, from: e.target.value })}
          />
          <label htmlFor="period-to">Al (vuoto = ancora oggi)</label>
          <input
            id="period-to"
            type="date"
            value={period.to}
            onChange={(e) => setPeriod({ ...period, to: e.target.value })}
          />
          <label htmlFor="period-basis">Titolo (proprietà, leasing, noleggio…)</label>
          <input
            id="period-basis"
            value={period.basis}
            maxLength={120}
            onChange={(e) => setPeriod({ ...period, basis: e.target.value })}
          />
          <span className="actions">
            <button type="submit" disabled={!period.from || call.isPending}>
              Aggiungi il periodo
            </button>
          </span>
        </form>
      )}
      {write && (
        <>
          <h3>Dati del mezzo</h3>
          <form
            className="form"
            aria-label="Dati del mezzo"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              call.mutate({ url: path, method: 'PUT', body: vehicleBody(form) });
            }}
          >
            <VehicleFields form={form} setForm={setForm} idPrefix="edit-vehicle" />
            <p className="muted">
              Cambiare targa, tipo, classe Euro o massa toglie la conferma del mezzo.
            </p>
            <span className="actions">
              <button type="submit" disabled={call.isPending}>
                Salva
              </button>
              {v.status !== 'CONFIRMED' && (
                <button
                  type="button"
                  className="secondary"
                  disabled={call.isPending}
                  onClick={() => call.mutate({ url: `${path}/confirm`, method: 'POST' })}
                >
                  Conferma i dati
                </button>
              )}
            </span>
          </form>
          <h3>Decisione dell’ufficio</h3>
          <label htmlFor="vehicle-decision">Il mezzo conta per il rimborso?</label>
          <select
            id="vehicle-decision"
            value={decision}
            onChange={(e) => setDecision(e.target.value as '' | 'ELIGIBLE' | 'EXCLUDED')}
          >
            <option value="">Come dicono classe Euro e massa</option>
            <option value="ELIGIBLE">Sì, ammesso dall’ufficio</option>
            <option value="EXCLUDED">No, escluso dall’ufficio</option>
          </select>
          {decision && (
            <>
              <label htmlFor="vehicle-reason">Motivo</label>
              <textarea
                id="vehicle-reason"
                value={reason}
                maxLength={1000}
                onChange={(e) => setReason(e.target.value)}
              />
            </>
          )}
          <span className="actions">
            <button
              type="button"
              className="secondary"
              disabled={call.isPending || (decision !== '' && reason.trim().length < 3)}
              onClick={() =>
                call.mutate({
                  url: `${path}/eligibility`,
                  method: 'POST',
                  body: { eligibility: decision || null, reason: decision ? reason : null },
                })
              }
            >
              Salva la decisione
            </button>
          </span>
        </>
      )}
      {call.isError && <Problem error={call.error} />}
      <span className="actions">
        {canManage && (
          <button
            type="button"
            className="secondary"
            disabled={call.isPending}
            onClick={() =>
              call.mutate({ url: `${path}/${v.archived ? 'restore' : 'archive'}`, method: 'POST' })
            }
          >
            {v.archived ? 'Ripristina' : 'Archivia'}
          </button>
        )}
        <button type="button" className="secondary" onClick={onClose}>
          Chiudi
        </button>
      </span>
    </section>
  );
}

// --- km --------------------------------------------------------------------------------------------

/**
 * ART-A5: the delegate asks the company, in chat, for the km and vehicles still missing in a
 * quarter: once a day.
 */
function AskForKm({ base, quarter, missing }: { base: string; quarter: string; missing: number }) {
  const { api } = useSession();
  const ask = useMutation({
    mutationFn: () =>
      api<{ missingKm: string[]; toConfirm: string[] }>(`${base}/km/request`, {
        method: 'POST',
        body: { quarter },
      }),
  });
  if (missing === 0 && !ask.isSuccess) return null;
  return (
    <div className="actions">
      <button
        type="button"
        className="secondary"
        disabled={ask.isPending || ask.isSuccess}
        onClick={() => ask.mutate()}
      >
        Chiedi i km all’impresa
      </button>
      {ask.isSuccess && (
        <span role="status">
          Richiesta mandata in chat all’impresa: {ask.data.missingKm.length} km da scrivere,{' '}
          {ask.data.toConfirm.length} mezzi da confermare.
        </span>
      )}
      {ask.isError && <Problem error={ask.error} />}
    </div>
  );
}

function KmTab({
  scope,
  data,
  canManage,
  setQuarter,
}: {
  scope: Scope;
  data: ExciseOverview;
  canManage: boolean;
  setQuarter: (q: string) => void;
}) {
  const { api } = useSession();
  const refresh = useRefresh(scope);
  const active = data.vehicles.filter((v) => !v.archived);
  const [form, setForm] = useState({ vehicleId: '', start: '', end: '', source: '' });
  const vehicleId = form.vehicleId || active[0]?.id || '';
  const save = useMutation({
    mutationFn: () =>
      api(`${scope.base}/km`, {
        method: 'POST',
        body: {
          vehicleId,
          quarter: data.quarter,
          start: form.start,
          end: form.end,
          source: orNull(form.source),
        },
      }),
    onSuccess: async () => {
      setForm({ vehicleId: '', start: '', end: '', source: '' });
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`${scope.base}/km/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const unit = active.find((v) => v.id === vehicleId)?.unit === 'HOURS' ? 'ore' : 'km';
  return (
    <>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          onClick={() => setQuarter(shiftQuarter(data.quarter, -1))}
        >
          ← Trimestre prima
        </button>
        <strong>
          {quarterLabel(data.quarter)} (dal {dayLabel(data.quarterStart)} al{' '}
          {dayLabel(data.quarterEnd)})
        </strong>
        <button
          type="button"
          className="secondary"
          onClick={() => setQuarter(shiftQuarter(data.quarter, 1))}
        >
          Trimestre dopo →
        </button>
      </div>
      {data.missingReadings.length > 0 && (
        <p className="warn">Mancano i km di: {data.missingReadings.join(', ')}.</p>
      )}
      {scope.delegatedFor && canManage && (
        <AskForKm
          base={scope.base}
          quarter={data.quarter}
          missing={
            data.missingReadings.length +
            data.vehicles.filter((v) => !v.archived && v.status === 'TO_CONFIRM').length
          }
        />
      )}
      {data.readings.length === 0 ? (
        <p className="muted">Nessuna lettura per questo trimestre.</p>
      ) : (
        <table className="list cards" aria-label="Km del trimestre">
          <thead>
            <tr>
              <th>Targa</th>
              <th>Inizio</th>
              <th>Fine</th>
              <th>Percorsi</th>
              <th>Da dove</th>
              {canManage && <th>Azioni</th>}
            </tr>
          </thead>
          <tbody>
            {data.readings.map((r) => (
              <tr key={r.id}>
                <td data-label="Targa">{r.plate}</td>
                <td data-label="Inizio">{meterLabel(r.start)}</td>
                <td data-label="Fine">{meterLabel(r.end)}</td>
                <td data-label="Percorsi">
                  {meterLabel(r.total)} {r.unitLabel}
                  {r.partial ? ' (possesso per una parte del trimestre)' : ''}
                </td>
                <td data-label="Da dove">{r.source ?? '—'}</td>
                {canManage && (
                  <td data-label="Azioni">
                    <button
                      type="button"
                      className="secondary"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(r.id)}
                    >
                      Elimina
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {remove.isError && <Problem error={remove.error} />}
      {canManage && active.length > 0 && (
        <form
          className="card form"
          aria-labelledby="km-title"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2 id="km-title">Letture di {quarterLabel(data.quarter)}</h2>
          <p className="muted">
            Lettura del contachilometri (o contaore) all’inizio e alla fine del trimestre. Inserita
            di nuovo per lo stesso mezzo, sostituisce la precedente.
          </p>
          <label htmlFor="km-vehicle">Mezzo</label>
          <select
            id="km-vehicle"
            value={vehicleId}
            onChange={(e) => setForm({ ...form, vehicleId: e.target.value })}
          >
            {active.map((v) => (
              <option key={v.id} value={v.id}>
                {v.plate}
              </option>
            ))}
          </select>
          <label htmlFor="km-start">Inizio ({unit})</label>
          <input
            id="km-start"
            inputMode="decimal"
            value={form.start}
            onChange={(e) => setForm({ ...form, start: e.target.value })}
          />
          <label htmlFor="km-end">Fine ({unit})</label>
          <input
            id="km-end"
            inputMode="decimal"
            value={form.end}
            onChange={(e) => setForm({ ...form, end: e.target.value })}
          />
          <label htmlFor="km-source">Da dove vengono (cronotachigrafo, officina…)</label>
          <input
            id="km-source"
            value={form.source}
            maxLength={300}
            onChange={(e) => setForm({ ...form, source: e.target.value })}
          />
          <span className="actions">
            <button
              type="submit"
              disabled={!vehicleId || !form.start.trim() || !form.end.trim() || save.isPending}
            >
              Salva le letture
            </button>
          </span>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </>
  );
}
