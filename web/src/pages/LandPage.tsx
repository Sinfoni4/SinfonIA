import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';

import { describeError, type Me, allows, allowsAll } from '../api/client';
import {
  cropStartText,
  describeAnomaly,
  describeCropCheck,
  fileToBase64,
  hectares,
  IMPORT_STATUS_LABELS,
  italianDate,
  percent,
  TENURE_KIND_LABELS,
  TENURE_STATE_LABELS,
  tenureSummary,
  toShare,
  parseCoordinate,
  splitCoordinates,
  toSquareMetres,
  summarySource,
  type AreaSummary,
  type AreaUnit,
  type MatchProposal,
  type CropLine,
  type CropPlan,
  type CropPlanVersion,
  type CropStart,
  type ImportPreview,
  type LandAnomaly,
  type Parcel,
  type Plot,
  type Tenure,
  type TenureKind,
} from '../api/land';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import type { ReceivedGrant } from '../api/delegations';
import type { ArchiveDocument } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

type Tab = 'parcels' | 'plots' | 'crops' | 'anomalies';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'parcels', label: 'Particelle' },
  { id: 'plots', label: 'Appezzamenti' },
  { id: 'crops', label: 'Piano colturale' },
  { id: 'anomalies', label: 'Da verificare' },
];

/** Fase 3A: the land of the company. */
export function LandPage({ me }: { me: Me }) {
  return (
    <>
      <h1>Terreni</h1>
      <Land
        apiBase="/land"
        documentsPath={allows(me, 'document.read') ? '/documents' : null}
        canManage={allowsAll(me, 'land.manage')}
        owner={null}
      />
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
          documentsPath={`/grants/${grantId}/documents`}
          canManage={grant.operations.includes('UPDATE')}
          owner={grant.grantor.name}
        />
      )}
    </>
  );
}

function Land({
  apiBase,
  documentsPath,
  canManage,
  owner,
}: {
  apiBase: string;
  /** Fase 3B: where to choose the contract of a title from. */
  /** Null when the archive is not reachable: no document to choose (A4-1). */
  documentsPath: string | null;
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
      <div className="actions section-tabs" role="group" aria-label="Sezioni dei terreni">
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
      {tab === 'parcels' && (
        <Parcels apiBase={apiBase} documentsPath={documentsPath} canManage={canManage} />
      )}
      {tab === 'plots' && <Plots apiBase={apiBase} canManage={canManage} />}
      {tab === 'crops' && (
        <CropPlanSection
          apiBase={apiBase}
          canManage={canManage}
          canApprove={canManage && owner === null}
        />
      )}
      {tab === 'anomalies' && <Anomalies apiBase={apiBase} />}
      {tab === 'anomalies' && owner === null && canManage && <FieldBookMatches />}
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

function Parcels({
  apiBase,
  documentsPath,
  canManage,
}: {
  apiBase: string;
  /** Null when the archive is not reachable: no document to choose (A4-1). */
  documentsPath: string | null;
  canManage: boolean;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const list = useLand<Parcel[]>(apiBase, '/parcels');
  const [form, setForm] = useState(EMPTY_PARCEL);
  const [editing, setEditing] = useState<string | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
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
              <th>Titolo</th>
              <th>Azioni</th>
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
                <td data-label="Titolo">{tenureSummary(p.tenures)}</td>
                <td data-label="Azioni">
                  <div className="actions">
                    <button
                      type="button"
                      className="link"
                      aria-expanded={open === p.id}
                      aria-label={`Titoli di ${p.label}`}
                      onClick={() => setOpen(open === p.id ? null : p.id)}
                    >
                      Titoli
                    </button>
                    {canManage && (
                      <>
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
                            <button
                              type="button"
                              className="link"
                              onClick={() => setArchiving(null)}
                            >
                              Annulla
                            </button>
                          </>
                        ) : (
                          <button type="button" className="link" onClick={() => setArchiving(p.id)}>
                            Archivia
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {archive.isError && <Problem error={archive.error} />}
      {open && rows.some((p) => p.id === open) && (
        <Tenures
          key={open}
          apiBase={apiBase}
          documentsPath={documentsPath}
          parcel={rows.find((p) => p.id === open)!}
          canManage={canManage}
          onClose={() => setOpen(null)}
        />
      )}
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

// --- conduct titles (Fase 3B) --------------------------------------------------------------------

const TENURE_KINDS = Object.keys(TENURE_KIND_LABELS) as TenureKind[];

const EMPTY_TENURE = {
  kind: 'AFFITTO' as TenureKind,
  from: '',
  to: '',
  share: '',
  area: '',
  unit: 'ha' as AreaUnit,
  grantor: '',
  documentId: '',
  notes: '',
};

function tenureForm(t: Tenure): typeof EMPTY_TENURE {
  return {
    kind: t.kind,
    from: t.validFrom,
    to: t.validTo ?? '',
    share: t.share === null ? '' : String(t.share / 100).replace('.', ','),
    area: t.area === null ? '' : String(t.area),
    unit: 'm2',
    grantor: t.grantor ?? '',
    // A document the person cannot see stays as it is: it is not sent back.
    documentId: t.document && 'id' in t.document ? t.document.id : '',
    notes: t.notes ?? '',
  };
}

function TenureLine({ t }: { t: Tenure }) {
  return (
    <>
      <strong>{TENURE_KIND_LABELS[t.kind]}</strong>
      {` · dal ${italianDate(t.validFrom)}`}
      {t.validTo ? ` al ${italianDate(t.validTo)}` : ''}
      {t.share !== null ? ` · quota ${percent(t.share)}` : ''}
      {t.area !== null ? ` · ${hectares(t.area)}` : ''}
      {t.grantor ? ` · concedente ${t.grantor}` : ''}
      {' · '}
      <span className="muted">{t.archivedAt ? 'ritirato' : TENURE_STATE_LABELS[t.state]}</span>
      {t.document && (
        <>
          {' · '}
          {'id' in t.document ? (
            <Link to={`/archivio/${t.document.id}`}>{t.document.title}</Link>
          ) : (
            <span className="muted">documento riservato</span>
          )}
        </>
      )}
      {t.notes && <span className="muted"> · {t.notes}</span>}
    </>
  );
}

function Tenures({
  apiBase,
  documentsPath,
  parcel,
  canManage,
  onClose,
}: {
  apiBase: string;
  /** Null when the archive is not reachable: no document to choose (A4-1). */
  documentsPath: string | null;
  parcel: Parcel;
  canManage: boolean;
  onClose: () => void;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const list = useLand<Tenure[]>(apiBase, `/parcels/${parcel.id}/tenures`);
  const [form, setForm] = useState(EMPTY_TENURE);
  const [editing, setEditing] = useState<Tenure | null>(null);
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const documents = useQuery({
    queryKey: ['land-documents', documentsPath, search],
    queryFn: () =>
      api<{ items: ArchiveDocument[] }>(
        `${documentsPath}?state=active&limit=100${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`,
      ),
    enabled: canManage && documentsPath !== null,
    retry: false,
  });
  const area = form.area.trim() ? toSquareMetres(form.area, form.unit) : null;
  const share = form.share.trim() ? toShare(form.share) : null;
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['land', apiBase] });
    await queryClient.invalidateQueries({ queryKey: ['deadlines'] });
  };
  const hiddenDocument =
    editing?.document !== null && editing?.document !== undefined
      ? !('id' in editing.document)
      : false;
  const save = useMutation({
    mutationFn: () =>
      api(
        editing ? `${apiBase}/tenures/${editing.id}` : `${apiBase}/parcels/${parcel.id}/tenures`,
        {
          method: editing ? 'PATCH' : 'POST',
          body: {
            kind: form.kind,
            from: form.from,
            to: form.to || null,
            share: typeof share === 'number' ? share : null,
            area: typeof area === 'number' ? area : null,
            grantor: form.kind === 'PROPRIETA' ? null : form.grantor.trim() || null,
            // A document hidden to this person is left as it is.
            ...(hiddenDocument ? {} : { documentId: form.documentId || null }),
            notes: form.notes.trim() || null,
          },
        },
      ),
    onSuccess: async () => {
      setForm(EMPTY_TENURE);
      setEditing(null);
      await refresh();
    },
  });
  const withdraw = useMutation({
    mutationFn: (id: string) =>
      api(`${apiBase}/tenures/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      setWithdrawing(null);
      await refresh();
    },
  });
  const set = (key: keyof typeof EMPTY_TENURE, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    save.reset();
  };
  const ready =
    form.from !== '' &&
    (form.to === '' || form.to >= form.from) &&
    typeof area !== 'string' &&
    typeof share !== 'string';
  const rows = list.data ?? [];
  const choices = documents.data?.items ?? [];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <section className="card" aria-labelledby="tenures-title">
      <h2 id="tenures-title">Titoli di conduzione · {parcel.label}</h2>
      <p className="muted">
        La fine di un titolo che non è di proprietà diventa una scadenza, con i promemoria
        dell&apos;azienda.
      </p>
      {list.isError && <Problem error={list.error} />}
      {list.data && rows.length === 0 && <p className="muted">Nessun titolo.</p>}
      {rows.length > 0 && (
        <ul className="plain" aria-label={`Titoli di conduzione di ${parcel.label}`}>
          {rows.map((t) => (
            <li key={t.id}>
              <TenureLine t={t} />
              {canManage && !t.archivedAt && (
                <span className="actions">
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setEditing(t);
                      setForm(tenureForm(t));
                      save.reset();
                    }}
                  >
                    Modifica
                  </button>
                  {withdrawing === t.id ? (
                    <>
                      <button
                        type="button"
                        className="danger"
                        disabled={withdraw.isPending}
                        onClick={() => withdraw.mutate(t.id)}
                      >
                        Sì, ritira
                      </button>
                      <button type="button" className="link" onClick={() => setWithdrawing(null)}>
                        Annulla
                      </button>
                    </>
                  ) : (
                    <button type="button" className="link" onClick={() => setWithdrawing(t.id)}>
                      Ritira
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {withdraw.isError && <Problem error={withdraw.error} />}
      {canManage && (
        <form className="form" onSubmit={submit} aria-labelledby="tenure-form-title">
          <h3 id="tenure-form-title">{editing ? 'Modifica il titolo' : 'Nuovo titolo'}</h3>
          <label htmlFor="tenure-kind">Tipo</label>
          <select id="tenure-kind" value={form.kind} onChange={(e) => set('kind', e.target.value)}>
            {TENURE_KINDS.map((k) => (
              <option key={k} value={k}>
                {TENURE_KIND_LABELS[k]}
              </option>
            ))}
          </select>
          <label htmlFor="tenure-from">Dal</label>
          <input
            id="tenure-from"
            type="date"
            value={form.from}
            onChange={(e) => set('from', e.target.value)}
          />
          <label htmlFor="tenure-to">Al (facoltativo)</label>
          <input
            id="tenure-to"
            type="date"
            value={form.to}
            onChange={(e) => set('to', e.target.value)}
          />
          {form.to !== '' && form.from !== '' && form.to < form.from && (
            <p className="error" role="alert">
              La data di fine non può essere prima dell&apos;inizio
            </p>
          )}
          <label htmlFor="tenure-share">Quota di comproprietà in % (facoltativa)</label>
          <input
            id="tenure-share"
            inputMode="decimal"
            placeholder="vuota = 100%"
            value={form.share}
            onChange={(e) => set('share', e.target.value)}
          />
          {typeof share === 'string' && (
            <p className="error" role="alert">
              {share}
            </p>
          )}
          <label htmlFor="tenure-area">Superficie condotta (facoltativa)</label>
          <span className="actions">
            <input
              id="tenure-area"
              inputMode="decimal"
              placeholder="vuota = tutta la particella"
              value={form.area}
              onChange={(e) => set('area', e.target.value)}
            />
            <select
              aria-label="Unità della superficie condotta"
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
          {form.kind !== 'PROPRIETA' && (
            <>
              <label htmlFor="tenure-grantor">Concedente (facoltativo)</label>
              <input
                id="tenure-grantor"
                maxLength={120}
                value={form.grantor}
                onChange={(e) => set('grantor', e.target.value)}
              />
            </>
          )}
          {hiddenDocument ? (
            <p className="muted">Il documento collegato è riservato: resta collegato com&apos;è.</p>
          ) : documentsPath === null || documents.isError ? (
            <p className="muted">L&apos;archivio dei documenti non è disponibile.</p>
          ) : (
            <>
              <label htmlFor="tenure-document-search">Cerca il documento nell&apos;archivio</label>
              <input
                id="tenure-document-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <label htmlFor="tenure-document">Documento (facoltativo)</label>
              <select
                id="tenure-document"
                value={form.documentId}
                onChange={(e) => set('documentId', e.target.value)}
              >
                <option value="">nessuno</option>
                {editing?.document &&
                  'id' in editing.document &&
                  !choices.some((d) => d.id === form.documentId) &&
                  form.documentId === editing.document.id && (
                    <option value={editing.document.id}>{editing.document.title}</option>
                  )}
                {choices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </>
          )}
          <label htmlFor="tenure-notes">Note</label>
          <textarea
            id="tenure-notes"
            rows={2}
            maxLength={1000}
            value={form.notes}
            onChange={(e) => set('notes', e.target.value)}
          />
          <span className="actions">
            <button type="submit" disabled={!ready || save.isPending}>
              {editing ? 'Salva il titolo' : 'Aggiungi il titolo'}
            </button>
            {editing && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setEditing(null);
                  setForm(EMPTY_TENURE);
                }}
              >
                Annulla
              </button>
            )}
          </span>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
      <p>
        <button type="button" className="link" onClick={onClose}>
          Chiudi i titoli
        </button>
      </p>
    </section>
  );
}

// --- crop plan (Fase 3C) -------------------------------------------------------------------------

const EMPTY_CROP = {
  plotId: '',
  crop: '',
  variety: '',
  area: '',
  unit: 'ha' as AreaUnit,
  start: '' as '' | CropStart,
  startDate: '',
  harvestDate: '',
  notes: '',
};

function cropForm(l: CropLine): typeof EMPTY_CROP {
  return {
    plotId: l.plotId,
    crop: l.crop,
    variety: l.variety ?? '',
    area: String(l.area),
    unit: 'm2',
    start: l.start ?? '',
    startDate: l.startDate ?? '',
    harvestDate: l.harvestDate ?? '',
    notes: l.notes ?? '',
  };
}

function CropLinesTable({
  label,
  lines,
  previous,
  actions,
}: {
  label: string;
  lines: CropLine[];
  previous?: Record<string, string[]>;
  actions?: (l: CropLine) => ReactNode;
}) {
  return (
    <table className="list cards" aria-label={label}>
      <thead>
        <tr>
          <th>Appezzamento</th>
          <th>Coltura</th>
          <th>Superficie</th>
          <th>Semina o trapianto</th>
          <th>Raccolta</th>
          {actions && <th>Azioni</th>}
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.id}>
            <td data-label="Appezzamento">
              {l.plotName}
              {previous?.[l.plotId] && (
                <span className="muted"> · l&apos;anno prima: {previous[l.plotId].join(', ')}</span>
              )}
            </td>
            <td data-label="Coltura">
              {l.crop}
              {l.variety && <span className="muted"> · {l.variety}</span>}
              {l.notes && <span className="muted"> · {l.notes}</span>}
            </td>
            <td data-label="Superficie">{hectares(l.area)}</td>
            <td data-label="Semina o trapianto">{cropStartText(l)}</td>
            <td data-label="Raccolta">{l.harvestDate ? italianDate(l.harvestDate) : '—'}</td>
            {actions && <td data-label="Azioni">{actions(l)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CropPlanSection({
  apiBase,
  canManage,
  canApprove,
}: {
  apiBase: string;
  canManage: boolean;
  canApprove: boolean;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const thisYear = new Date().getFullYear();
  const [campaign, setCampaign] = useState(thisYear);
  const plan = useLand<CropPlan>(apiBase, `/crop-plans/${campaign}`);
  const plots = useLand<Plot[]>(apiBase, '/plots');
  const [form, setForm] = useState(EMPTY_CROP);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [openVersion, setOpenVersion] = useState<string | null>(null);
  const version = useQuery({
    queryKey: ['land', apiBase, 'crop-plan-version', openVersion],
    queryFn: () => api<CropPlanVersion>(`${apiBase}/crop-plan-versions/${openVersion}`),
    enabled: openVersion !== null,
  });
  const area = form.area.trim() ? toSquareMetres(form.area, form.unit) : null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['land', apiBase] });
  const save = useMutation({
    mutationFn: () =>
      api(
        editing
          ? `${apiBase}/crop-plan-lines/${editing}`
          : `${apiBase}/crop-plans/${campaign}/lines`,
        {
          method: editing ? 'PATCH' : 'POST',
          body: {
            plotId: form.plotId,
            crop: form.crop,
            variety: form.variety.trim() || null,
            area: typeof area === 'number' ? area : 0,
            start: form.start || null,
            startDate: form.startDate || null,
            harvestDate: form.harvestDate || null,
            notes: form.notes.trim() || null,
          },
        },
      ),
    onSuccess: async () => {
      setForm(EMPTY_CROP);
      setEditing(null);
      // A changed draft is no longer the version just approved.
      approve.reset();
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api(`${apiBase}/crop-plan-lines/${id}/remove`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      setRemoving(null);
      approve.reset();
      await refresh();
    },
  });
  const approve = useMutation({
    mutationFn: () =>
      api<{ id: string; version: number }>(`${apiBase}/crop-plans/${campaign}/approve`, {
        method: 'POST',
        body: {},
      }),
    onSuccess: async () => {
      setApproving(false);
      await refresh();
    },
  });
  const set = (key: keyof typeof EMPTY_CROP, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    save.reset();
  };
  const data = plan.data;
  const latest = data?.versions[0];
  const datesWrong =
    form.startDate !== '' && form.harvestDate !== '' && form.harvestDate < form.startDate;
  const ready =
    form.plotId !== '' && form.crop.trim() !== '' && typeof area === 'number' && !datesWrong;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  const years = [thisYear - 2, thisYear - 1, thisYear, thisYear + 1, thisYear + 2];

  return (
    <section aria-labelledby="crop-plan-title">
      <h2 id="crop-plan-title">Piano colturale</h2>
      <label htmlFor="crop-campaign">Campagna</label>
      <select
        id="crop-campaign"
        value={campaign}
        onChange={(e) => {
          setCampaign(Number(e.target.value));
          setEditing(null);
          setForm(EMPTY_CROP);
          setOpenVersion(null);
          approve.reset();
        }}
      >
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
      {plan.isError && <Problem error={plan.error} />}
      {data && (
        <>
          <p className="muted">
            {latest
              ? `Versione ${latest.version} approvata il ${italianDate(latest.approvedAt.slice(0, 10))}${
                  latest.approvedBy ? ` da ${latest.approvedBy}` : ''
                }.`
              : 'Nessuna versione approvata.'}
            {latest && data.changed && ' La bozza ha modifiche non ancora approvate.'}
          </p>
          {data.checks.length > 0 && (
            <ul className="plain" aria-label="Da verificare nel piano">
              {data.checks.map((c, i) => (
                <li key={i}>⚠ {describeCropCheck(c)}</li>
              ))}
            </ul>
          )}
          <h3>Bozza</h3>
          {data.draft.length === 0 ? (
            <p className="muted">Nessuna coltura nella bozza.</p>
          ) : (
            <CropLinesTable
              label={`Bozza del piano colturale ${campaign}`}
              lines={data.draft}
              previous={data.previous}
              actions={
                canManage
                  ? (l) => (
                      <div className="actions">
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            setEditing(l.id);
                            setForm(cropForm(l));
                            save.reset();
                          }}
                        >
                          Modifica
                        </button>
                        {removing === l.id ? (
                          <>
                            <button
                              type="button"
                              className="danger"
                              disabled={remove.isPending}
                              onClick={() => remove.mutate(l.id)}
                            >
                              Sì, togli
                            </button>
                            <button
                              type="button"
                              className="link"
                              onClick={() => setRemoving(null)}
                            >
                              Annulla
                            </button>
                          </>
                        ) : (
                          <button type="button" className="link" onClick={() => setRemoving(l.id)}>
                            Togli
                          </button>
                        )}
                      </div>
                    )
                  : undefined
              }
            />
          )}
          {remove.isError && <Problem error={remove.error} />}
          {canApprove && data.draft.length > 0 && data.changed && (
            <div className="actions">
              {approving ? (
                <>
                  <span>La versione {(latest?.version ?? 0) + 1} non si potrà più modificare.</span>
                  <button
                    type="button"
                    disabled={approve.isPending}
                    onClick={() => approve.mutate()}
                  >
                    Sì, approva
                  </button>
                  <button type="button" className="link" onClick={() => setApproving(false)}>
                    Annulla
                  </button>
                </>
              ) : (
                <button type="button" onClick={() => setApproving(true)}>
                  Approva la versione {(latest?.version ?? 0) + 1}
                </button>
              )}
            </div>
          )}
          {approve.isSuccess && <p role="status">Versione {approve.data.version} approvata.</p>}
          {approve.isError && <Problem error={approve.error} />}
          {canManage && (
            <form className="card form" onSubmit={submit} aria-labelledby="crop-form-title">
              <h3 id="crop-form-title">{editing ? 'Modifica la coltura' : 'Nuova coltura'}</h3>
              <label htmlFor="crop-plot">Appezzamento</label>
              <select
                id="crop-plot"
                value={form.plotId}
                onChange={(e) => set('plotId', e.target.value)}
              >
                <option value="">scegli…</option>
                {(plots.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({hectares(p.area)})
                  </option>
                ))}
              </select>
              {form.plotId && data.previous[form.plotId] && (
                <p className="muted">L&apos;anno prima: {data.previous[form.plotId].join(', ')}</p>
              )}
              <label htmlFor="crop-name">Coltura</label>
              <input
                id="crop-name"
                list="crop-names"
                maxLength={80}
                value={form.crop}
                onChange={(e) => set('crop', e.target.value)}
              />
              <datalist id="crop-names">
                {data.cropNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              <label htmlFor="crop-variety">Varietà (facoltativa)</label>
              <input
                id="crop-variety"
                maxLength={80}
                value={form.variety}
                onChange={(e) => set('variety', e.target.value)}
              />
              <label htmlFor="crop-area">Superficie</label>
              <span className="actions">
                <input
                  id="crop-area"
                  inputMode="decimal"
                  value={form.area}
                  onChange={(e) => set('area', e.target.value)}
                />
                <select
                  aria-label="Unità della superficie della coltura"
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
              <label htmlFor="crop-start">Semina o trapianto (facoltativo)</label>
              <select
                id="crop-start"
                value={form.start}
                onChange={(e) => set('start', e.target.value)}
              >
                <option value="">non indicato</option>
                <option value="SEMINA">Semina</option>
                <option value="TRAPIANTO">Trapianto</option>
              </select>
              <label htmlFor="crop-start-date">Data di semina o trapianto (facoltativa)</label>
              <input
                id="crop-start-date"
                type="date"
                value={form.startDate}
                onChange={(e) => set('startDate', e.target.value)}
              />
              <label htmlFor="crop-harvest">Raccolta prevista (facoltativa)</label>
              <input
                id="crop-harvest"
                type="date"
                value={form.harvestDate}
                onChange={(e) => set('harvestDate', e.target.value)}
              />
              {datesWrong && (
                <p className="error" role="alert">
                  La raccolta non può essere prima della semina o del trapianto
                </p>
              )}
              <label htmlFor="crop-notes">Note</label>
              <textarea
                id="crop-notes"
                rows={2}
                maxLength={1000}
                value={form.notes}
                onChange={(e) => set('notes', e.target.value)}
              />
              <span className="actions">
                <button type="submit" disabled={!ready || save.isPending}>
                  {editing ? 'Salva la coltura' : 'Aggiungi alla bozza'}
                </button>
                {editing && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setEditing(null);
                      setForm(EMPTY_CROP);
                    }}
                  >
                    Annulla
                  </button>
                )}
              </span>
              {save.isError && <Problem error={save.error} />}
            </form>
          )}
          <AreaSummaryTable apiBase={apiBase} campaign={campaign} />
          <h3>Versioni approvate</h3>
          {data.versions.length === 0 ? (
            <p className="muted">Nessuna.</p>
          ) : (
            <ul className="plain" aria-label={`Versioni del piano colturale ${campaign}`}>
              {data.versions.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    className="link"
                    aria-expanded={openVersion === v.id}
                    onClick={() => setOpenVersion(openVersion === v.id ? null : v.id)}
                  >
                    Versione {v.version}
                  </button>
                  {` · ${italianDate(v.approvedAt.slice(0, 10))}`}
                  {v.approvedBy ? ` · ${v.approvedBy}` : ''}
                  {` · ${v.lines} ${v.lines === 1 ? 'coltura' : 'colture'}`}
                </li>
              ))}
            </ul>
          )}
          {openVersion && version.isError && <Problem error={version.error} />}
          {openVersion && version.data && version.data.id === openVersion && (
            <CropLinesTable
              label={`Versione ${version.data.version} del piano colturale ${version.data.campaign}`}
              lines={version.data.lines}
            />
          )}
        </>
      )}
    </section>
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
      <PhotoDistance apiBase={apiBase} canManage={canManage} />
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
      <PlotReference plot={plot} apiBase={apiBase} canManage={canManage} />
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

/**
 * Fase 5F-1: the distance beyond which a photo of the archive is «lontana dall'appezzamento», for
 * the whole company.
 */
function PhotoDistance({ apiBase, canManage }: { apiBase: string; canManage: boolean }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const current = useLand<{ metres: number }>(apiBase, '/photo-distance');
  const [value, setValue] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api(`${apiBase}/photo-distance`, { method: 'PUT', body: { metres: Number(value) } }),
    onSuccess: async () => {
      setValue('');
      await queryClient.invalidateQueries({ queryKey: ['land', apiBase, '/photo-distance'] });
    },
  });
  if (!current.data) return current.isError ? <Problem error={current.error} /> : null;
  const metres = Number(value);
  return (
    <section className="card form" aria-labelledby="photo-distance-title">
      <h2 id="photo-distance-title">Foto e appezzamenti</h2>
      <p className="muted">
        Una foto dell&apos;archivio con la posizione è segnalata «lontana dall&apos;appezzamento»
        quando è a più di <strong>{current.data.metres} m</strong> da ogni appezzamento con un punto
        di riferimento.
      </p>
      {canManage && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <label htmlFor="photo-distance">Nuova distanza in metri (da 20 a 20000)</label>
          <span className="actions">
            <input
              id="photo-distance"
              inputMode="numeric"
              value={value}
              onChange={(e) => {
                setValue(e.target.value.replace(/\D/g, ''));
                save.reset();
              }}
            />
            <button
              type="submit"
              disabled={!value || metres < 20 || metres > 20000 || save.isPending}
            >
              Salva la distanza
            </button>
          </span>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </section>
  );
}

/** Fase 5F-1: the reference point of a plot, to tell the photos taken far from it. */
function PlotReference({
  plot,
  apiBase,
  canManage,
}: {
  plot: Plot;
  apiBase: string;
  canManage: boolean;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const latValue = lat.trim() ? parseCoordinate(lat, 90) : null;
  const lonValue = lon.trim() ? parseCoordinate(lon, 180) : null;
  const save = useMutation({
    mutationFn: (reference: { lat: number; lon: number } | null) =>
      api(`${apiBase}/plots/${plot.id}`, {
        method: 'PATCH',
        body: { name: plot.name, notes: plot.notes, reference },
      }),
    onSuccess: async () => {
      setEditing(false);
      setLat('');
      setLon('');
      await queryClient.invalidateQueries({ queryKey: ['land', apiBase] });
    },
  });
  const point = plot.reference
    ? `${plot.reference.lat.toLocaleString('it-IT', { maximumFractionDigits: 6 })}; ${plot.reference.lon.toLocaleString('it-IT', { maximumFractionDigits: 6 })}`
    : null;
  return (
    <div>
      <p className="muted">
        Punto di riferimento per le foto: {point ?? 'nessuno'}
        {canManage && !editing && (
          <>
            {' '}
            <button type="button" className="link" onClick={() => setEditing(true)}>
              {point ? 'Cambia' : 'Aggiungi'}
            </button>
            {point && (
              <>
                {' '}
                <button
                  type="button"
                  className="link"
                  disabled={save.isPending}
                  onClick={() => save.mutate(null)}
                >
                  Togli
                </button>
              </>
            )}
          </>
        )}
      </p>
      {editing && (
        <form
          className="form"
          aria-label={`Punto di riferimento di ${plot.name}`}
          onSubmit={(e) => {
            e.preventDefault();
            if (typeof latValue === 'number' && typeof lonValue === 'number') {
              save.mutate({ lat: latValue, lon: lonValue });
            }
          }}
        >
          <p className="muted">
            Puoi copiare le coordinate da una mappa, es. «45.9505, 13.4705», e incollarle nella
            latitudine.
          </p>
          <label htmlFor={`ref-lat-${plot.id}`}>Latitudine</label>
          <input
            id={`ref-lat-${plot.id}`}
            inputMode="decimal"
            value={lat}
            onChange={(e) => {
              const both = splitCoordinates(e.target.value);
              setLat(both ? both.lat : e.target.value);
              if (both) setLon(both.lon);
              save.reset();
            }}
          />
          {typeof latValue === 'string' && (
            <p className="error" role="alert">
              {latValue}
            </p>
          )}
          <label htmlFor={`ref-lon-${plot.id}`}>Longitudine</label>
          <input
            id={`ref-lon-${plot.id}`}
            inputMode="decimal"
            value={lon}
            onChange={(e) => {
              setLon(e.target.value);
              save.reset();
            }}
          />
          {typeof lonValue === 'string' && (
            <p className="error" role="alert">
              {lonValue}
            </p>
          )}
          <span className="actions">
            <button
              type="submit"
              disabled={
                typeof latValue !== 'number' || typeof lonValue !== 'number' || save.isPending
              }
            >
              Salva il punto
            </button>
            <button type="button" className="link" onClick={() => setEditing(false)}>
              Annulla
            </button>
          </span>
        </form>
      )}
      {save.isError && <Problem error={save.error} />}
    </div>
  );
}

// --- problems ------------------------------------------------------------------------------------

// --- field book and land (Fase 3D) --------------------------------------------------------------

/** The areas of a campaign: per crop, and the land held, the plots and the plan. */
function AreaSummaryTable({ apiBase, campaign }: { apiBase: string; campaign: number }) {
  const summary = useLand<AreaSummary>(apiBase, `/area-summary/${campaign}`);
  const data = summary.data;
  return (
    <section aria-labelledby="area-summary-title">
      <h3 id="area-summary-title">Quadro delle superfici {campaign}</h3>
      {summary.isError && <Problem error={summary.error} />}
      {data && (
        <>
          <p className="muted">{summarySource(data.source)}</p>
          {data.crops.length > 0 && (
            <table className="list cards" aria-label={`Superfici per coltura ${campaign}`}>
              <thead>
                <tr>
                  <th>Coltura</th>
                  <th>Superficie</th>
                  <th>Appezzamenti</th>
                </tr>
              </thead>
              <tbody>
                {data.crops.map((c) => (
                  <tr key={c.crop}>
                    <td data-label="Coltura">{c.crop}</td>
                    <td data-label="Superficie">{hectares(c.area)}</td>
                    <td data-label="Appezzamenti">{c.plots.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ul className="plain" aria-label={`Totali delle superfici ${campaign}`}>
            <li>Terreni condotti oggi (superficie catastale): {hectares(data.totals.held)}</li>
            <li>Negli appezzamenti oggi: {hectares(data.totals.plots)}</li>
            <li>Nel piano colturale: {hectares(data.totals.planned)}</li>
          </ul>
          {data.heldWithoutArea.length > 0 && (
            <p className="muted">
              Senza superficie catastale, non contate: {data.heldWithoutArea.join('; ')}.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** Entries of the field book written before the link: a person confirms the plot. */
function FieldBookMatches() {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const list = useLand<MatchProposal[]>('/land', '/field-book/matches');
  const plots = useLand<Plot[]>('/land', '/plots');
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const confirm = useMutation({
    mutationFn: (input: { recordId: string; plotId: string }) =>
      api(`/land/field-book/matches/${input.recordId}/confirm`, {
        method: 'POST',
        body: { plotId: input.plotId },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['land', '/land'] }),
  });
  const rows = list.data ?? [];
  if (list.data && rows.length === 0) return null;
  return (
    <section className="card" aria-labelledby="field-book-matches-title">
      <h2 id="field-book-matches-title">Quaderno da collegare agli appezzamenti</h2>
      <p className="muted">
        Voci scritte prima del collegamento: conferma l&apos;appezzamento. La voce viene rettificata
        e il testo di prima resta nel suo storico.
      </p>
      {list.isError && <Problem error={list.error} />}
      {rows.length > 0 && (
        <ul className="plain" aria-label="Voci del quaderno da collegare">
          {rows.map((m) => {
            const value = chosen[m.recordId] ?? m.proposed?.id ?? '';
            return (
              <li key={m.recordId}>
                <strong>{m.title}</strong>
                {m.date ? ` · ${italianDate(m.date)}` : ''}
                {` · scritto «${m.plotText}»`}
                <span className="actions">
                  <select
                    aria-label={`Appezzamento di ${m.title}`}
                    value={value}
                    onChange={(e) => setChosen((c) => ({ ...c, [m.recordId]: e.target.value }))}
                  >
                    <option value="">scegli…</option>
                    {(plots.data ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!value || confirm.isPending}
                    onClick={() => confirm.mutate({ recordId: m.recordId, plotId: value })}
                  >
                    {m.proposed && value === m.proposed.id
                      ? `Conferma «${m.proposed.name}»`
                      : 'Collega'}
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {confirm.isError && <Problem error={confirm.error} />}
    </section>
  );
}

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
