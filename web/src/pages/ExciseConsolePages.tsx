import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import {
  DATE_RULE_LABELS,
  describeExciseError,
  dayLabel,
  euroLabel,
  PLANT_TYPE_LABELS,
  quarterLabel,
  RATE_STATE_LABELS,
  RATE_STEP_LABELS,
  READER_LABELS,
  type DateRule,
  type ExciseRateState,
  type PlantType,
  type RateTableDetail,
  type RateTableSummary,
  type Supplier,
  type SupplierReader,
} from '../api/excise';
import { formatDateTime } from '../api/organization';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase ART-A1-2a (ART-32): the excise refund rates and the fuel suppliers in the platform console.
 * A table is loaded from a file, checked, sent to review and published by another person.
 */

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeExciseError(error)}
    </p>
  );
}

function Verified({ verified }: { verified: boolean }) {
  return verified ? <span>verificata sull’informativa ADM</span> : <strong>non verificata</strong>;
}

// --- rate tables ----------------------------------------------------------------------------------

export function ExciseRatesPage() {
  const { api } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['platform-excise-rates'],
    queryFn: () => api<RateTableSummary[]>('/platform/excise/rate-tables'),
  });
  const upload = useMutation({
    mutationFn: (body: unknown) =>
      api<{ id: string }>('/platform/excise/rate-tables', { method: 'POST', body }),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: ['platform-excise-rates'] });
      void navigate(`/piattaforma/accise/${created.id}`);
    },
  });
  return (
    <>
      <h1>Aliquote accise</h1>
      <p className="muted">
        Le tabelle del rimborso delle accise sul gasolio commerciale, una per trimestre, dalle
        informative ADM. Chi carica una tabella non la pubblica: serve un’altra persona. Il rimborso
        è sempre l’accisa del periodo meno 403,22 € per 1.000 litri; una tabella che non torna non
        va in revisione.
      </p>
      <section className="card form" aria-labelledby="excise-import-title">
        <h2 id="excise-import-title">Carica una tabella</h2>
        <p className="muted">
          File JSON con trimestre, aliquota agevolata, fonte, «verificata» e righe per quadro. Entra
          come bozza, con il numero di versione successivo del suo trimestre.
        </p>
        <label htmlFor="excise-file">File (.json)</label>
        <input
          id="excise-file"
          type="file"
          accept=".json,application/json"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setFileError(null);
          }}
        />
        <span className="actions">
          <button
            type="button"
            disabled={!file || upload.isPending}
            onClick={() => {
              if (!file) return;
              void file.text().then((text) => {
                let body: unknown;
                try {
                  body = JSON.parse(text);
                } catch {
                  setFileError('Il file non è un JSON leggibile.');
                  return;
                }
                upload.mutate(body, { onError: (err) => setFileError(describeExciseError(err)) });
              });
            }}
          >
            Carica come bozza
          </button>
        </span>
        {fileError && (
          <p className="error" role="alert">
            {fileError}
          </p>
        )}
      </section>
      {list.isError && <Problem error={list.error} />}
      {list.data && list.data.length === 0 && <p className="muted">Nessuna tabella caricata.</p>}
      {list.data && list.data.length > 0 && (
        <table className="list cards" aria-label="Tabelle delle aliquote">
          <thead>
            <tr>
              <th>Trimestre</th>
              <th>Versione</th>
              <th>Stato</th>
              <th>Fonte</th>
              <th>Caricata da</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((t) => (
              <tr key={t.id}>
                <td data-label="Trimestre">
                  <Link to={`/piattaforma/accise/${t.id}`}>{quarterLabel(t.quarter)}</Link>
                </td>
                <td data-label="Versione">{t.version}</td>
                <td data-label="Stato">
                  {RATE_STATE_LABELS[t.state]} · <Verified verified={t.verified} />
                </td>
                <td data-label="Fonte">{t.source}</td>
                <td data-label="Caricata da">{t.createdBy ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

export function ExciseRatePage() {
  const { id = '' } = useParams();
  const { api } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const detail = useQuery({
    queryKey: ['platform-excise-rate', id],
    queryFn: () => api<RateTableDetail>(`/platform/excise/rate-tables/${id}`),
  });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['platform-excise-rates'] });
    await queryClient.invalidateQueries({ queryKey: ['platform-excise-rate', id] });
  };
  const move = useMutation({
    mutationFn: (to: ExciseRateState) =>
      api(`/platform/excise/rate-tables/${id}/state`, {
        method: 'POST',
        body: { to, reason: reason.trim() || null },
      }),
    onSuccess: async () => {
      setReason('');
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/platform/excise/rate-tables/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['platform-excise-rates'] });
      void navigate('/piattaforma/accise');
    },
  });
  const t = detail.data;
  const needsReason = t?.next.some((n) => n.reason) ?? false;
  return (
    <>
      <p>
        <Link to="/piattaforma/accise">← Aliquote accise</Link>
      </p>
      {detail.isError && <Problem error={detail.error} />}
      {t && (
        <>
          <h1>
            Aliquote accise · {quarterLabel(t.quarter)} · versione {t.version}
          </h1>
          <p>
            {RATE_STATE_LABELS[t.state]} · <Verified verified={t.verified} />
          </p>
          <dl className="facts">
            <dt>Fonte</dt>
            <dd>
              {t.sourceUrl ? (
                <a href={t.sourceUrl} target="_blank" rel="noreferrer">
                  {t.source}
                </a>
              ) : (
                t.source
              )}
            </dd>
            <dt>Aliquota agevolata</dt>
            <dd>{euroLabel(t.reducedRatePer1000L)} € per 1.000 litri</dd>
            <dt>Caricata da</dt>
            <dd>{t.createdBy ?? '—'}</dd>
            {t.publishedBy && (
              <>
                <dt>Pubblicata da</dt>
                <dd>
                  {t.publishedBy}
                  {t.publishedAt ? `, ${formatDateTime(t.publishedAt)}` : ''}
                </dd>
              </>
            )}
            {t.notes && (
              <>
                <dt>Note</dt>
                <dd>{t.notes}</dd>
              </>
            )}
          </dl>
          {t.problems.length > 0 ? (
            <section className="card" aria-labelledby="excise-problems-title">
              <h2 id="excise-problems-title">Controlli non superati</h2>
              <ul>
                {t.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </section>
          ) : (
            <p className="muted">
              Controlli superati: rimborsi giusti, nessun buco né sovrapposizione.
            </p>
          )}
          <table className="list cards" aria-label="Righe della tabella">
            <thead>
              <tr>
                <th>Prodotto</th>
                <th>Quadro</th>
                <th>Dal</th>
                <th>Al</th>
                <th>Accisa (€/1.000 L)</th>
                <th>Rimborso (€/1.000 L)</th>
              </tr>
            </thead>
            <tbody>
              {t.rows.map((r) => (
                <tr key={`${r.productClass}-${r.from}`}>
                  <td data-label="Prodotto">{r.productLabel}</td>
                  <td data-label="Quadro">{r.quadro}</td>
                  <td data-label="Dal">{dayLabel(r.from)}</td>
                  <td data-label="Al">{dayLabel(r.to)}</td>
                  <td data-label="Accisa (€/1.000 L)">{euroLabel(r.normalRatePer1000L)}</td>
                  <td data-label="Rimborso (€/1.000 L)">{euroLabel(r.refundPer1000L)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(t.next.length > 0 || t.state === 'DRAFT') && (
            <section className="card form" aria-labelledby="excise-steps-title">
              <h2 id="excise-steps-title">Passaggi</h2>
              {t.isAuthor && t.state === 'IN_REVIEW' && (
                <p className="muted">
                  L’hai caricata tu: la pubblica o la respinge un’altra persona.
                </p>
              )}
              {needsReason && (
                <>
                  <label htmlFor="excise-reason">Motivo (serve per rimandare o respingere)</label>
                  <textarea
                    id="excise-reason"
                    value={reason}
                    maxLength={1000}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </>
              )}
              <span className="actions">
                {t.next.map((n) => (
                  <button
                    key={n.to}
                    type="button"
                    className={
                      n.to === 'PUBLISHED' || n.to === 'IN_REVIEW' ? undefined : 'secondary'
                    }
                    disabled={move.isPending || (n.reason && !reason.trim())}
                    onClick={() => move.mutate(n.to)}
                  >
                    {RATE_STEP_LABELS[n.to]}
                  </button>
                ))}
                {t.state === 'DRAFT' && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate()}
                  >
                    Elimina la bozza
                  </button>
                )}
              </span>
              {move.isError && <Problem error={move.error} />}
              {remove.isError && <Problem error={remove.error} />}
            </section>
          )}
          <h2>Storia</h2>
          <ul>
            {t.events.map((e) => (
              <li key={`${e.at}-${e.toState}`}>
                {formatDateTime(e.at)} · {RATE_STATE_LABELS[e.toState]}
                {e.changedBy ? ` · ${e.changedBy}` : ''}
                {e.reason ? ` · ${e.reason}` : ''}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

// --- suppliers ------------------------------------------------------------------------------------

type SupplierForm = {
  name: string;
  vatNumber: string;
  plantType: PlantType;
  dateRule: DateRule;
  reader: SupplierReader;
  notes: string;
};

const EMPTY_SUPPLIER: SupplierForm = {
  name: '',
  vatNumber: '',
  plantType: 'ROAD',
  dateRule: 'REFUEL',
  reader: 'GENERIC',
  notes: '',
};

const supplierBody = (f: SupplierForm) => ({
  name: f.name.trim(),
  vatNumber: f.vatNumber.trim(),
  plantType: f.plantType,
  dateRule: f.plantType === 'ROAD' ? 'REFUEL' : f.dateRule,
  reader: f.reader,
  notes: f.notes.trim() || null,
});

function SupplierFields({
  form,
  setForm,
  idPrefix,
}: {
  form: SupplierForm;
  setForm: (f: SupplierForm) => void;
  idPrefix: string;
}) {
  return (
    <>
      <label htmlFor={`${idPrefix}-name`}>Nome</label>
      <input
        id={`${idPrefix}-name`}
        value={form.name}
        maxLength={200}
        onChange={(e) => setForm({ ...form, name: e.target.value })}
      />
      <label htmlFor={`${idPrefix}-vat`}>Partita IVA</label>
      <input
        id={`${idPrefix}-vat`}
        value={form.vatNumber}
        maxLength={30}
        onChange={(e) => setForm({ ...form, vatNumber: e.target.value })}
      />
      <label htmlFor={`${idPrefix}-plant`}>Tipo di impianto</label>
      <select
        id={`${idPrefix}-plant`}
        value={form.plantType}
        onChange={(e) => {
          const plantType = e.target.value as PlantType;
          setForm({ ...form, plantType, dateRule: plantType === 'ROAD' ? 'REFUEL' : 'EDAS' });
        }}
      >
        {(Object.keys(PLANT_TYPE_LABELS) as PlantType[]).map((p) => (
          <option key={p} value={p}>
            {PLANT_TYPE_LABELS[p]}
          </option>
        ))}
      </select>
      <label htmlFor={`${idPrefix}-rule`}>Giorno che decide l’aliquota</label>
      <select
        id={`${idPrefix}-rule`}
        value={form.plantType === 'ROAD' ? 'REFUEL' : form.dateRule}
        disabled={form.plantType === 'ROAD'}
        onChange={(e) => setForm({ ...form, dateRule: e.target.value as DateRule })}
      >
        {(Object.keys(DATE_RULE_LABELS) as DateRule[]).map((d) => (
          <option key={d} value={d}>
            {DATE_RULE_LABELS[d]}
          </option>
        ))}
      </select>
      <label htmlFor={`${idPrefix}-reader`}>Lettura delle fatture</label>
      <select
        id={`${idPrefix}-reader`}
        value={form.reader}
        onChange={(e) => setForm({ ...form, reader: e.target.value as SupplierReader })}
      >
        {(Object.keys(READER_LABELS) as SupplierReader[]).map((r) => (
          <option key={r} value={r}>
            {READER_LABELS[r]}
          </option>
        ))}
      </select>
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

export function ExciseSuppliersPage() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [archived, setArchived] = useState(false);
  const [form, setForm] = useState<SupplierForm>(EMPTY_SUPPLIER);
  const [editing, setEditing] = useState<{ id: string; form: SupplierForm } | null>(null);
  const list = useQuery({
    queryKey: ['platform-excise-suppliers', archived],
    queryFn: () => api<Supplier[]>(`/platform/excise/suppliers${archived ? '?archived=true' : ''}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['platform-excise-suppliers'] });
  const create = useMutation({
    mutationFn: () =>
      api('/platform/excise/suppliers', { method: 'POST', body: supplierBody(form) }),
    onSuccess: async () => {
      setForm(EMPTY_SUPPLIER);
      await refresh();
    },
  });
  const save = useMutation({
    mutationFn: (e: { id: string; form: SupplierForm }) =>
      api(`/platform/excise/suppliers/${e.id}`, { method: 'PATCH', body: supplierBody(e.form) }),
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (s: Supplier) =>
      api(`/platform/excise/suppliers/${s.id}/${s.archived ? 'restore' : 'archive'}`, {
        method: 'POST',
      }),
    onSuccess: refresh,
  });
  return (
    <>
      <h1>Fornitori di carburante</h1>
      <p className="muted">
        Un solo elenco per tutte le imprese: un fornitore di molti associati si inserisce una volta.
        Per un impianto stradale l’aliquota segue il giorno del rifornimento; per un impianto
        privato di solito il giorno di arrivo del gasolio, dall’e-DAS.
      </p>
      <form
        className="card form"
        aria-labelledby="new-supplier-title"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <h2 id="new-supplier-title">Nuovo fornitore</h2>
        <SupplierFields form={form} setForm={setForm} idPrefix="new-supplier" />
        <span className="actions">
          <button
            type="submit"
            disabled={!form.name.trim() || !form.vatNumber.trim() || create.isPending}
          >
            Aggiungi il fornitore
          </button>
        </span>
        {create.isError && <Problem error={create.error} />}
      </form>
      <span className="actions">
        <label>
          <input
            type="checkbox"
            checked={archived}
            onChange={(e) => setArchived(e.target.checked)}
          />{' '}
          Mostra anche gli archiviati
        </label>
      </span>
      {list.isError && <Problem error={list.error} />}
      {archive.isError && <Problem error={archive.error} />}
      {list.data && list.data.length === 0 && <p className="muted">Nessun fornitore.</p>}
      {list.data && list.data.length > 0 && (
        <table className="list cards" aria-label="Fornitori di carburante">
          <thead>
            <tr>
              <th>Nome</th>
              <th>Partita IVA</th>
              <th>Impianto</th>
              <th>Giorno dell’aliquota</th>
              <th>Lettura delle fatture</th>
              <th>Azioni</th>
            </tr>
          </thead>
          <tbody>
            {list.data.map((s) => (
              <tr key={s.id}>
                <td data-label="Nome">
                  {s.name}
                  {s.archived ? ' (archiviato)' : ''}
                </td>
                <td data-label="Partita IVA">{s.vatNumber}</td>
                <td data-label="Impianto">{s.plantLabel}</td>
                <td data-label="Giorno dell’aliquota">{s.dateRuleLabel}</td>
                <td data-label="Lettura delle fatture">{READER_LABELS[s.reader]}</td>
                <td data-label="Azioni">
                  <span className="actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        setEditing({
                          id: s.id,
                          form: {
                            name: s.name,
                            vatNumber: s.vatNumber,
                            plantType: s.plantType,
                            dateRule: s.dateRule,
                            reader: s.reader,
                            notes: s.notes ?? '',
                          },
                        })
                      }
                    >
                      Modifica
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={archive.isPending}
                      onClick={() => archive.mutate(s)}
                    >
                      {s.archived ? 'Ripristina' : 'Archivia'}
                    </button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <form
          className="card form"
          aria-labelledby="edit-supplier-title"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            save.mutate(editing);
          }}
        >
          <h2 id="edit-supplier-title">Modifica il fornitore</h2>
          <SupplierFields
            form={editing.form}
            setForm={(f) => setEditing({ ...editing, form: f })}
            idPrefix="edit-supplier"
          />
          <span className="actions">
            <button type="submit" disabled={save.isPending}>
              Salva
            </button>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>
              Annulla
            </button>
          </span>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </>
  );
}
