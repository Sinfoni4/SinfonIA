import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';

import { describeError, type Me } from '../api/client';
import {
  describeAnomaly,
  fileToBase64,
  hectares,
  IMPORT_STATUS_LABELS,
  toSquareMetres,
  type AreaUnit,
  type ImportPreview,
  type LandAnomaly,
  type Parcel,
  type Plot,
} from '../api/land';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import type { ReceivedGrant } from '../api/delegations';

type Tab = 'parcels' | 'plots' | 'anomalies';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'parcels', label: 'Particelle' },
  { id: 'plots', label: 'Appezzamenti' },
  { id: 'anomalies', label: 'Da verificare' },
];

/** Fase 3A: the land of the company. */
export function LandPage({ me }: { me: Me }) {
  const staff = me.current.role !== 'MEMBER';
  return (
    <>
      <h1>Terreni</h1>
      <Land apiBase="/land" canManage={staff} owner={null} />
    </>
  );
}

/** Fase 3A: the land of a company through a delegation that covers it. */
export function DelegatedLandPage() {
  const { grantId = '' } = useParams();
  const { api } = useSession();
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const grant = grants.data?.find((g) => g.id === grantId);
  return (
    <>
      <p>
        <Link to="/deleghe">← Deleghe</Link>
      </p>
      <h1>Terreni{grant ? ` di ${grant.grantor.name}` : ''}</h1>
      {grants.isError && (
        <p className="error" role="alert">
          {describeError(grants.error)}
        </p>
      )}
      {grant && (
        <Land
          apiBase={`/grants/${grantId}/land`}
          canManage={grant.operations.includes('UPDATE')}
          owner={grant.grantor.name}
        />
      )}
    </>
  );
}

function Land({
  apiBase,
  canManage,
  owner,
}: {
  apiBase: string;
  canManage: boolean;
  owner: string | null;
}) {
  const [tab, setTab] = useState<Tab>('parcels');
  return (
    <>
      <p className="muted">
        {owner ? `Stai lavorando sui dati di ${owner}. ` : ''}
        Le particelle sono quelle catastali; gli appezzamenti sono i campi come li coltivi, fatti di
        parti di particelle. Nessuno dei due è la superficie ammissibile PAC.
      </p>
      <div className="actions" role="group" aria-label="Sezioni dei terreni">
        {TABS.map((t) => (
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
      {tab === 'parcels' && <Parcels apiBase={apiBase} canManage={canManage} />}
      {tab === 'plots' && <Plots apiBase={apiBase} canManage={canManage} />}
      {tab === 'anomalies' && <Anomalies apiBase={apiBase} />}
    </>
  );
}

function useLand<T>(apiBase: string, path: string) {
  const { api } = useSession();
  return useQuery({
    queryKey: ['land', apiBase, path],
    queryFn: () => api<T>(`${apiBase}${path}`),
  });
}

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeError(error)}
    </p>
  );
}

// --- parcels -------------------------------------------------------------------------------------

const EMPTY_PARCEL = {
  municipality: '',
  municipalityCode: '',
  sheet: '',
  number: '',
  sub: '',
  area: '',
  unit: 'ha' as AreaUnit,
  notes: '',
};

function Parcels({ apiBase, canManage }: { apiBase: string; canManage: boolean }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const list = useLand<Parcel[]>(apiBase, '/parcels');
  const [form, setForm] = useState(EMPTY_PARCEL);
  const [editing, setEditing] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);
  const area = form.area.trim() ? toSquareMetres(form.area, form.unit) : null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['land', apiBase] });
  const save = useMutation({
    mutationFn: () =>
      api(editing ? `${apiBase}/parcels/${editing}` : `${apiBase}/parcels`, {
        method: editing ? 'PATCH' : 'POST',
        body: {
          municipality: form.municipality,
          municipalityCode: form.municipalityCode.trim() || null,
          sheet: form.sheet,
          number: form.number,
          sub: form.sub.trim() || null,
          cadastralArea: typeof area === 'number' ? area : null,
          notes: form.notes.trim() || null,
        },
      }),
    onSuccess: async () => {
      setForm(EMPTY_PARCEL);
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) =>
      api(`${apiBase}/parcels/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      setArchiving(null);
      await refresh();
    },
  });
  const set = (key: keyof typeof EMPTY_PARCEL, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    save.reset();
  };
  const rows = list.data ?? [];
  const ready =
    form.municipality.trim() && form.sheet.trim() && form.number.trim() && typeof area !== 'string';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <>
      {list.isError && <Problem error={list.error} />}
      {list.data && rows.length === 0 && <p className="muted">Nessuna particella.</p>}
      {rows.length > 0 && (
        <table className="list cards" aria-label="Particelle">
          <thead>
            <tr>
              <th>Particella</th>
              <th>Superficie catastale</th>
              <th>Negli appezzamenti</th>
              {canManage && <th>Azioni</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <td data-label="Particella">
                  {p.label}
                  {p.municipalityCode && <span className="muted"> · {p.municipalityCode}</span>}
                </td>
                <td data-label="Superficie catastale">
                  {p.cadastralArea === null ? '—' : hectares(p.cadastralArea)}
                </td>
                <td data-label="Negli appezzamenti">
                  {p.plots.length === 0
                    ? 'nessuno'
                    : p.plots.map((x) => `${x.name} (${hectares(x.area)})`).join(', ')}
                </td>
                {canManage && (
                  <td data-label="Azioni">
                    <div className="actions">
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setEditing(p.id);
                          setForm({
                            municipality: p.municipality,
                            municipalityCode: p.municipalityCode ?? '',
                            sheet: p.sheet,
                            number: p.number,
                            sub: p.sub ?? '',
                            area: p.cadastralArea === null ? '' : String(p.cadastralArea),
                            unit: 'm2',
                            notes: p.notes ?? '',
                          });
                        }}
                      >
                        Modifica
                      </button>
                      {archiving === p.id ? (
                        <>
                          <button
                            type="button"
                            className="danger"
                            disabled={archive.isPending}
                            onClick={() => archive.mutate(p.id)}
                          >
                            Sì, archivia
                          </button>
                          <button type="button" className="link" onClick={() => setArchiving(null)}>
                            Annulla
                          </button>
                        </>
                      ) : (
                        <button type="button" className="link" onClick={() => setArchiving(p.id)}>
                          Archivia
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {archive.isError && <Problem error={archive.error} />}
      {canManage && (
        <form className="card form" onSubmit={submit} aria-labelledby="parcel-form-title">
          <h2 id="parcel-form-title">{editing ? 'Modifica la particella' : 'Nuova particella'}</h2>
          <label htmlFor="parcel-municipality">Comune</label>
          <input
            id="parcel-municipality"
            maxLength={120}
            value={form.municipality}
            onChange={(e) => set('municipality', e.target.value)}
          />
          <label htmlFor="parcel-code">Codice catastale del Comune (facoltativo)</label>
          <input
            id="parcel-code"
            maxLength={4}
            placeholder="es. D014"
            value={form.municipalityCode}
            onChange={(e) => set('municipalityCode', e.target.value)}
          />
          <label htmlFor="parcel-sheet">Foglio</label>
          <input
            id="parcel-sheet"
            maxLength={20}
            value={form.sheet}
            onChange={(e) => set('sheet', e.target.value)}
          />
          <label htmlFor="parcel-number">Particella</label>
          <input
            id="parcel-number"
            maxLength={20}
            value={form.number}
            onChange={(e) => set('number', e.target.value)}
          />
          <label htmlFor="parcel-sub">Subalterno (facoltativo)</label>
          <input
            id="parcel-sub"
            maxLength={20}
            value={form.sub}
            onChange={(e) => set('sub', e.target.value)}
          />
          <label htmlFor="parcel-area">Superficie catastale (facoltativa)</label>
          <span className="actions">
            <input
              id="parcel-area"
              inputMode="decimal"
              value={form.area}
              onChange={(e) => set('area', e.target.value)}
            />
            <select
              aria-label="Unità della superficie catastale"
              value={form.unit}
              onChange={(e) => set('unit', e.target.value)}
            >
              <option value="ha">ettari</option>
              <option value="m2">m²</option>
            </select>
          </span>
          {typeof area === 'string' && (
            <p className="error" role="alert">
              {area}
            </p>
          )}
          {typeof area === 'number' && <p className="muted">= {hectares(area)}</p>}
          <label htmlFor="parcel-notes">Note</label>
          <textarea
            id="parcel-notes"
            rows={2}
            maxLength={1000}
            value={form.notes}
            onChange={(e) => set('notes', e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={!ready || save.isPending}>
              {editing ? 'Salva le modifiche' : 'Aggiungi la particella'}
            </button>
            {editing && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setEditing(null);
                  setForm(EMPTY_PARCEL);
                }}
              >
                Annulla
              </button>
            )}
          </span>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
      {canManage && <Import apiBase={apiBase} />}
    </>
  );
}

function Import({ apiBase }: { apiBase: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: async (confirm: boolean) =>
      api<ImportPreview>(`${apiBase}/import`, {
        method: 'POST',
        body: { fileName: file!.name, contentBase64: await fileToBase64(file!), confirm },
      }),
    onSuccess: async (result, confirm) => {
      if (confirm) {
        setPreview(null);
        setFile(null);
        setDone(`Importate ${result.counts.NEW} particelle.`);
        await queryClient.invalidateQueries({ queryKey: ['land', apiBase] });
      } else {
        setPreview(result);
      }
    },
  });
  const template = useMutation({
    mutationFn: () => api<{ fileName: string; csv: string }>('/land/template'),
    onSuccess: (t) => saveBlob(new Blob([t.csv], { type: 'text/csv;charset=utf-8' }), t.fileName),
  });

  return (
    <section className="card form" aria-labelledby="land-import-title">
      <h2 id="land-import-title">Importa da file</h2>
      <p className="muted">
        Compila il modello (CSV, si apre con Excel) oppure un file Excel con le stesse colonne.
        Prima vedi cosa entra; le particelle già presenti non vengono duplicate né cambiate.
      </p>
      <button type="button" className="secondary" onClick={() => template.mutate()}>
        Scarica il modello
      </button>
      <label htmlFor="land-import-file">File (.csv o .xlsx)</label>
      <input
        id="land-import-file"
        type="file"
        accept=".csv,.xlsx"
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          setPreview(null);
          setDone(null);
          send.reset();
        }}
      />
      <button type="button" disabled={!file || send.isPending} onClick={() => send.mutate(false)}>
        Controlla il file
      </button>
      {send.isError && <Problem error={send.error} />}
      {preview && (
        <>
          <p>
            Nuove: {preview.counts.NEW} · già presenti: {preview.counts.EXISTING} · ripetute nel
            file: {preview.counts.REPEATED} · da correggere: {preview.counts.ERROR}
          </p>
          <table className="list cards" aria-label="Anteprima dell'import">
            <thead>
              <tr>
                <th>Riga</th>
                <th>Particella</th>
                <th>Esito</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((r) => (
                <tr key={r.line}>
                  <td data-label="Riga">{r.line}</td>
                  <td data-label="Particella">{r.label ?? '—'}</td>
                  <td data-label="Esito">
                    {IMPORT_STATUS_LABELS[r.status]}
                    {r.errors.length > 0 && `: ${r.errors.join('; ')}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            type="button"
            disabled={preview.counts.NEW === 0 || send.isPending}
            onClick={() => send.mutate(true)}
          >
            Importa {preview.counts.NEW} particelle
          </button>
        </>
      )}
      {done && <p role="status">{done}</p>}
    </section>
  );
}

// --- plots ---------------------------------------------------------------------------------------

function Plots({ apiBase, canManage }: { apiBase: string; canManage: boolean }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [history, setHistory] = useState(false);
  const plots = useLand<Plot[]>(apiBase, history ? '/plots?history=true' : '/plots');
  const parcels = useLand<Parcel[]>(apiBase, '/parcels');
  const [name, setName] = useState('');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['land', apiBase] });
  const create = useMutation({
    mutationFn: () => api(`${apiBase}/plots`, { method: 'POST', body: { name } }),
    onSuccess: async () => {
      setName('');
      await refresh();
    },
  });
  const rows = plots.data ?? [];

  return (
    <>
      <label className="check">
        <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />
        Mostra anche i collegamenti chiusi
      </label>
      {plots.isError && <Problem error={plots.error} />}
      {plots.data && rows.length === 0 && <p className="muted">Nessun appezzamento.</p>}
      <ul className="review-list">
        {rows.map((p) => (
          <PlotCard
            key={p.id}
            plot={p}
            parcels={parcels.data ?? []}
            apiBase={apiBase}
            canManage={canManage}
          />
        ))}
      </ul>
      {canManage && (
        <form
          className="card form"
          aria-labelledby="plot-form-title"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <h2 id="plot-form-title">Nuovo appezzamento</h2>
          <label htmlFor="plot-name">Nome</label>
          <input
            id="plot-name"
            maxLength={120}
            placeholder="es. Vigna alta"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              create.reset();
            }}
          />
          <button type="submit" disabled={!name.trim() || create.isPending}>
            Aggiungi l&apos;appezzamento
          </button>
          {create.isError && <Problem error={create.error} />}
        </form>
      )}
    </>
  );
}

function PlotCard({
  plot,
  parcels,
  apiBase,
  canManage,
}: {
  plot: Plot;
  parcels: Parcel[];
  apiBase: string;
  canManage: boolean;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [parcelId, setParcelId] = useState('');
  const [area, setArea] = useState('');
  const [unit, setUnit] = useState<AreaUnit>('ha');
  const [from, setFrom] = useState('');
  const [archiving, setArchiving] = useState(false);
  const m2 = area.trim() ? toSquareMetres(area, unit) : null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['land', apiBase] });
  const link = useMutation({
    mutationFn: () =>
      api(`${apiBase}/plots/${plot.id}/links`, {
        method: 'POST',
        body: { parcelId, area: m2 as number, ...(from ? { from } : {}) },
      }),
    onSuccess: async () => {
      setParcelId('');
      setArea('');
      setFrom('');
      await refresh();
    },
  });
  const close = useMutation({
    mutationFn: (linkId: string) =>
      api(`${apiBase}/links/${linkId}/close`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const archive = useMutation({
    mutationFn: () => api(`${apiBase}/plots/${plot.id}/archive`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const open = (l: Plot['links'][number]) =>
    !l.validTo || l.validTo > new Date().toISOString().slice(0, 10);

  return (
    <li className="card">
      <p>
        <strong>{plot.name}</strong> <span className="muted">· {hectares(plot.area)} oggi</span>
      </p>
      {plot.links.length === 0 ? (
        <p className="muted">Nessuna particella collegata.</p>
      ) : (
        <ul className="plain" aria-label={`Particelle di ${plot.name}`}>
          {plot.links.map((l) => (
            <li key={l.id}>
              {l.parcelLabel} · {hectares(l.area)} · dal {l.validFrom}
              {l.validTo ? ` al ${l.validTo}` : ''}
              {canManage && open(l) && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="link"
                    disabled={close.isPending}
                    onClick={() => close.mutate(l.id)}
                  >
                    Togli da oggi
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {close.isError && <Problem error={close.error} />}
      {canManage && (
        <form
          className="form"
          aria-label={`Collega una particella a ${plot.name}`}
          onSubmit={(e) => {
            e.preventDefault();
            link.mutate();
          }}
        >
          <label htmlFor={`link-parcel-${plot.id}`}>Particella</label>
          <select
            id={`link-parcel-${plot.id}`}
            value={parcelId}
            onChange={(e) => {
              setParcelId(e.target.value);
              link.reset();
            }}
          >
            <option value="">Scegli…</option>
            {parcels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <label htmlFor={`link-area-${plot.id}`}>Superficie nell&apos;appezzamento</label>
          <span className="actions">
            <input
              id={`link-area-${plot.id}`}
              inputMode="decimal"
              value={area}
              onChange={(e) => {
                setArea(e.target.value);
                link.reset();
              }}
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
          <label htmlFor={`link-from-${plot.id}`}>Dal (vuoto: oggi)</label>
          <input
            id={`link-from-${plot.id}`}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={!parcelId || typeof m2 !== 'number' || link.isPending}>
              Collega
            </button>
            {archiving ? (
              <>
                <button
                  type="button"
                  className="danger"
                  disabled={archive.isPending}
                  onClick={() => archive.mutate()}
                >
                  Sì, archivia
                </button>
                <button type="button" className="link" onClick={() => setArchiving(false)}>
                  Annulla
                </button>
              </>
            ) : (
              <button type="button" className="link" onClick={() => setArchiving(true)}>
                Archivia l&apos;appezzamento
              </button>
            )}
          </span>
          {link.isError && <Problem error={link.error} />}
          {archive.isError && <Problem error={archive.error} />}
        </form>
      )}
    </li>
  );
}

// --- problems ------------------------------------------------------------------------------------

function Anomalies({ apiBase }: { apiBase: string }) {
  const list = useLand<LandAnomaly[]>(apiBase, '/anomalies');
  return (
    <section className="card" aria-labelledby="land-anomalies-title">
      <h2 id="land-anomalies-title">Da verificare</h2>
      <p className="muted">
        Segnalazioni da controllare: non bloccano nulla e non sono un giudizio di ammissibilità.
      </p>
      {list.isError && <Problem error={list.error} />}
      {list.data && list.data.length === 0 && <p>Niente da verificare.</p>}
      {list.data && list.data.length > 0 && (
        <ul className="plain">
          {list.data.map((a, i) => (
            <li key={`${a.kind}-${i}`}>{describeAnomaly(a)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
