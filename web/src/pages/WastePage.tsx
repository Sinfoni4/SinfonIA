import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { allowsAll, type Me } from '../api/client';
import { italianDate } from '../api/land';
import {
  describeWasteError,
  WASTE_PARTNER_KIND_LABELS,
  WASTE_PHYSICAL_STATE_LABELS,
  WASTE_REGIME_LABELS,
  type DocRef,
  type Screening,
  type WasteOverview,
  type WastePartner,
  type WastePartnerKind,
  type WastePhysicalState,
  type WasteRegime,
  type WasteSite,
  type WasteType,
} from '../api/waste';
import { useSession } from '../session/session';

import { useWasteScope, WasteScopeContext, type WasteScope } from './waste-scope';
import { WasteExportsTab as ExportsTab } from './WasteExports';
import { DeliveriesTab, FormsTab, RegisterTab, StockTab } from './WasteMovements';

import type { ReceivedGrant } from '../api/delegations';
import type { ArchiveDocument } from '../api/documents';
import type { FactDefinition, FactValue, Facts } from '../api/pacRules';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7B-1 (AGR-09): waste and RENTRI for farms and artisans. The guided check gives only
 * suggestions with their reasons: a person confirms the regime of each site. SinfonIA never
 * registers the company to RENTRI and never decides an EER code on its own. Fase 7B-2: the
 * register, the stock, the FIRs and the deliveries (WasteMovements.tsx).
 */

type Tab =
  | 'check'
  | 'sites'
  | 'types'
  | 'partners'
  | 'register'
  | 'stock'
  | 'forms'
  | 'deliveries'
  | 'exports';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'check', label: 'Verifica e iscrizione' },
  { id: 'sites', label: 'Sedi' },
  { id: 'types', label: 'Tipologie di rifiuto' },
  { id: 'partners', label: 'Trasportatori e impianti' },
  // Fase 7B-2
  { id: 'register', label: 'Registro' },
  { id: 'stock', label: 'Giacenze' },
  { id: 'forms', label: 'FIR' },
  { id: 'deliveries', label: 'Conferimenti' },
  // Fase 7B-3
  { id: 'exports', label: 'Export e fascicolo' },
];

const REGIMES = Object.keys(WASTE_REGIME_LABELS) as WasteRegime[];
const STATES = Object.keys(WASTE_PHYSICAL_STATE_LABELS) as WastePhysicalState[];
const KINDS = Object.keys(WASTE_PARTNER_KIND_LABELS) as WastePartnerKind[];

const when = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });

const list = (text: string) =>
  text
    .split(/[,;\n]/)
    .map((v) => v.trim())
    .filter(Boolean);

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeWasteError(error)}
    </p>
  );
}

function DocLink({ doc }: { doc: DocRef }) {
  const { docLink } = useWasteScope();
  return doc ? <Link to={docLink(doc.id)}>{doc.title}</Link> : null;
}

function regimeBadge(regime: WasteRegime | null) {
  if (!regime) return <span className="badge warn">Regime non confermato</span>;
  return (
    <span className={`badge ${regime === 'TO_VERIFY' ? 'warn' : ''}`}>
      {WASTE_REGIME_LABELS[regime]}
    </span>
  );
}

function useArchive(enabled: boolean) {
  const { base, archive } = useWasteScope();
  const { api } = useSession();
  return useQuery({
    queryKey: ['waste', base, 'documents', archive],
    queryFn: () => api<{ items: ArchiveDocument[] }>(`${archive ?? ''}?state=active&limit=100`),
    enabled: enabled && archive !== null,
    retry: false,
  });
}

function DocSelect({
  label,
  value,
  onChange,
  archive,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  archive: ArchiveDocument[] | null;
}) {
  if (archive === null) return null;
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">— nessuno —</option>
        {archive.map((d) => (
          <option key={d.id} value={d.id}>
            {d.title}
          </option>
        ))}
      </select>
    </label>
  );
}

export function WastePage({ me }: { me: Me }) {
  const scope = useWasteScope();
  const { base } = scope;
  const { api } = useSession();
  // A delegate writes with UPDATE in the delegation; in the company, who manages all of it.
  const canManage = scope.delegatedFor ? scope.canManage : allowsAll(me, 'waste_records.manage');
  const canExport = scope.delegatedFor ? scope.canExport : allowsAll(me, 'waste_records.export');
  const [tab, setTab] = useState<Tab>('check');
  const overview = useQuery({
    queryKey: ['waste', base, 'overview'],
    queryFn: () => api<WasteOverview>(base),
  });
  const docs = useArchive(canManage);
  const archive = docs.isSuccess ? docs.data.items : null;
  return (
    <>
      {scope.delegatedFor && (
        <p>
          <Link to="/deleghe">← Deleghe</Link>
        </p>
      )}
      <h1>Rifiuti e RENTRI{scope.delegatedFor ? ` per ${scope.delegatedFor}` : ''}</h1>
      <p className="muted">
        La verifica guidata usa le regole pubblicate dalla piattaforma e dà solo indicazioni con i
        loro motivi: il regime di ogni sede lo conferma una persona. SinfonIA non fa l’iscrizione al
        RENTRI e non decide da sola i codici EER: quelli proposti vanno confermati.
      </p>
      <div className="actions section-tabs" role="group" aria-label="Sezioni dei rifiuti">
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
      {overview.isError && <Problem error={overview.error} />}
      {overview.data && tab === 'check' && (
        <CheckTab data={overview.data} canManage={canManage} archive={archive} />
      )}
      {overview.data && tab === 'sites' && <SitesTab data={overview.data} canManage={canManage} />}
      {overview.data && tab === 'types' && (
        <TypesTab data={overview.data} canManage={canManage} archive={archive} />
      )}
      {overview.data && tab === 'partners' && (
        <PartnersTab canManage={canManage} archive={archive} />
      )}
      {overview.data && tab === 'register' && (
        <RegisterTab data={overview.data} canManage={canManage} />
      )}
      {overview.data && tab === 'stock' && <StockTab />}
      {overview.data && tab === 'forms' && (
        <FormsTab data={overview.data} canManage={canManage} archive={archive} />
      )}
      {overview.data && tab === 'deliveries' && (
        <DeliveriesTab data={overview.data} canManage={canManage} archive={archive} />
      )}
      {overview.data && tab === 'exports' && (
        <WasteScopeContext.Provider value={{ ...scope, canExport }}>
          <ExportsTab data={overview.data} />
        </WasteScopeContext.Provider>
      )}
    </>
  );
}

// --- check and registration ---------------------------------------------------------------------

function answerText(value: FactValue | undefined): string {
  if (value === undefined || value === null) return '';
  return String(value);
}

function AnswerInput({
  fact,
  value,
  onChange,
  disabled,
}: {
  fact: FactDefinition;
  value: FactValue | undefined;
  onChange: (v: FactValue | undefined) => void;
  disabled: boolean;
}) {
  const id = `waste-q-${fact.id}`;
  if (fact.type === 'boolean') {
    return (
      <label htmlFor={id}>
        {fact.label}
        <select
          id={id}
          disabled={disabled}
          value={value === true ? 'yes' : value === false ? 'no' : ''}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value === 'yes')}
        >
          <option value="">Non so</option>
          <option value="yes">Sì</option>
          <option value="no">No</option>
        </select>
      </label>
    );
  }
  if (fact.type === 'choice') {
    return (
      <label htmlFor={id}>
        {fact.label}
        <select
          id={id}
          disabled={disabled}
          value={answerText(value)}
          onChange={(e) => onChange(e.target.value || undefined)}
        >
          <option value="">Non so</option>
          {(fact.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <label htmlFor={id}>
      {fact.label}
      {fact.unit ? ` (${fact.unit})` : ''}
      <input
        id={id}
        inputMode="numeric"
        disabled={disabled}
        value={answerText(value)}
        onChange={(e) => {
          const v = e.target.value.replace(/\./g, '').replace(',', '.').trim();
          onChange(v === '' ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined);
        }}
      />
    </label>
  );
}

function CheckTab({
  data,
  canManage,
  archive,
}: {
  data: WasteOverview;
  canManage: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const sites = data.sites.filter((s) => !s.archivedAt);
  return (
    <>
      {data.rules === 0 && (
        <p className="card muted">
          La piattaforma non ha ancora pubblicato regole sui rifiuti: la verifica dirà «da
          verificare» finché non ci sono.
        </p>
      )}
      <ProfileForm data={data} canManage={canManage} archive={archive} />
      <h2>Sedi</h2>
      {sites.length === 0 && (
        <p className="muted">Aggiungi una sede nella scheda «Sedi» per fare la verifica.</p>
      )}
      <ul className="list cards">
        {sites.map((s) => (
          <SiteCheck key={s.id} site={s} canManage={canManage} archive={archive} />
        ))}
      </ul>
    </>
  );
}

function ProfileForm({
  data,
  canManage,
  archive,
}: {
  data: WasteOverview;
  canManage: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const { base } = useWasteScope();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const p = data.profile;
  const [answers, setAnswers] = useState<Facts>(p.answers);
  const [reg, setReg] = useState({
    rentriNumber: p.rentriNumber ?? '',
    rentriRegisteredOn: p.rentriRegisteredOn ?? '',
    rentriCancelledOn: p.rentriCancelledOn ?? '',
    managedBy: p.managedBy ?? '',
    annualFee: p.annualFee ? p.annualFee.replace('.', ',') : '',
    feePaidOn: p.feePaidOn ?? '',
    registrationDocumentId: p.registrationDocument?.id ?? '',
    notes: p.notes ?? '',
  });
  const [saved, setSaved] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/profile`, {
        method: 'PUT',
        body: {
          answers,
          rentriNumber: reg.rentriNumber.trim() || null,
          rentriRegisteredOn: reg.rentriRegisteredOn || null,
          rentriCancelledOn: reg.rentriCancelledOn || null,
          managedBy: reg.managedBy.trim() || null,
          annualFee: reg.annualFee.trim()
            ? reg.annualFee.replace(/\./g, '').replace(',', '.')
            : null,
          feePaidOn: reg.feePaidOn || null,
          registrationDocumentId: reg.registrationDocumentId || null,
          notes: reg.notes.trim() || null,
        },
      }),
    onSuccess: async () => {
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: ['waste', base] });
    },
  });
  const set = (k: keyof typeof reg) => (e: { target: { value: string } }) => {
    setSaved(false);
    setReg({ ...reg, [k]: e.target.value });
  };
  return (
    <form
      className="card form"
      aria-labelledby="waste-profile"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 id="waste-profile">L’azienda e i suoi rifiuti</h2>
      <p className="muted">
        Sono dichiarazioni dell’azienda: «Non so» lascia l’esito «da verificare». Un codice EER
        pericoloso confermato vale più della risposta «No» sui rifiuti pericolosi.
      </p>
      {data.questions.map((q) => (
        <AnswerInput
          key={q.id}
          fact={q}
          disabled={!canManage}
          value={answers[q.id]}
          onChange={(v) => {
            setSaved(false);
            const next = { ...answers };
            if (v === undefined) delete next[q.id];
            else next[q.id] = v;
            setAnswers(next);
          }}
        />
      ))}
      <h3>Iscrizione al RENTRI</h3>
      <p className="muted">
        Si scrive qui l’iscrizione fatta sul portale RENTRI (anche da un’associazione o da un CAA):
        SinfonIA non la fa al posto dell’azienda.
      </p>
      <label>
        Numero di iscrizione
        <input
          maxLength={60}
          value={reg.rentriNumber}
          onChange={set('rentriNumber')}
          disabled={!canManage}
        />
      </label>
      <label>
        Iscritta il
        <input
          type="date"
          value={reg.rentriRegisteredOn}
          onChange={set('rentriRegisteredOn')}
          disabled={!canManage}
        />
      </label>
      <label>
        Cancellata il
        <input
          type="date"
          value={reg.rentriCancelledOn}
          onChange={set('rentriCancelledOn')}
          disabled={!canManage}
        />
      </label>
      <label>
        Chi la gestisce (associazione, CAA, consulente)
        <input
          maxLength={200}
          value={reg.managedBy}
          onChange={set('managedBy')}
          disabled={!canManage}
        />
      </label>
      <label>
        Contributo annuo (€)
        <input
          inputMode="decimal"
          value={reg.annualFee}
          onChange={set('annualFee')}
          disabled={!canManage}
        />
      </label>
      <label>
        Contributo pagato il
        <input
          type="date"
          value={reg.feePaidOn}
          onChange={set('feePaidOn')}
          disabled={!canManage}
        />
      </label>
      {canManage ? (
        <DocSelect
          label="Ricevuta di iscrizione"
          value={reg.registrationDocumentId}
          onChange={(v) => {
            setSaved(false);
            setReg({ ...reg, registrationDocumentId: v });
          }}
          archive={archive}
        />
      ) : (
        p.registrationDocument && (
          <p>
            Ricevuta: <DocLink doc={p.registrationDocument} />
          </p>
        )
      )}
      <label>
        Note
        <textarea rows={2} value={reg.notes} onChange={set('notes')} disabled={!canManage} />
      </label>
      {canManage && (
        <button type="submit" disabled={save.isPending}>
          Salva
        </button>
      )}
      {saved && <p role="status">Salvato.</p>}
      {save.isError && <Problem error={save.error} />}
    </form>
  );
}

function ScreeningResults({ s }: { s: Screening }) {
  return (
    <details>
      <summary>Regole usate ({s.results.length})</summary>
      {s.results.length === 0 ? (
        <p className="muted">Nessuna regola pubblicata.</p>
      ) : (
        <ul className="list">
          {s.results.map((r) => (
            <li key={r.versionId}>
              <strong>{r.scopeLabel}</strong> · {r.title} ({r.code} v{r.version}):{' '}
              <span className={`badge ${r.outcome === 'APPLIES' ? '' : 'warn'}`}>
                {r.outcomeLabel}
              </span>
              <ul className="list muted">
                {r.reasons.map((x, i) => (
                  <li key={i}>
                    {x.value === true ? '✓' : x.value === false ? '✗' : '?'} {x.text}
                  </li>
                ))}
              </ul>
              {r.missing.length > 0 && <p className="muted">Mancano: {r.missing.join(', ')}</p>}
              {r.sources.length > 0 && (
                <p className="muted">
                  Fonti:{' '}
                  {r.sources.map((src, i) => (
                    <span key={i}>
                      {i > 0 ? ' · ' : ''}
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
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function SiteCheck({
  site,
  canManage,
  archive,
}: {
  site: WasteSite;
  canManage: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const { base } = useWasteScope();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const s = site.lastScreening;
  const [regime, setRegime] = useState<WasteRegime>(s?.suggested ?? 'TO_VERIFY');
  const [note, setNote] = useState('');
  const [documentId, setDocumentId] = useState('');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['waste', base] });
  const run = useMutation({
    mutationFn: () =>
      api<Screening>(`${base}/sites/${site.id}/screenings`, { method: 'POST', body: {} }),
    onSuccess: async (r) => {
      setRegime(r.suggested);
      await refresh();
    },
  });
  const confirm = useMutation({
    mutationFn: (id: string) =>
      api(`${base}/screenings/${id}/confirm`, {
        method: 'POST',
        body: { regime, note, documentId: documentId || null },
      }),
    onSuccess: async () => {
      setNote('');
      setDocumentId('');
      await refresh();
    },
  });
  return (
    <li className="card">
      <p>
        <strong>{site.name}</strong> {regimeBadge(site.regime)}
      </p>
      {site.regimeConfirmedAt && (
        <p className="muted">Regime confermato il {when(site.regimeConfirmedAt)}</p>
      )}
      {s ? (
        <>
          <p>
            Ultima verifica del {when(s.createdAt)}: suggerito <strong>{s.suggestedLabel}</strong>.{' '}
            {s.suggestedReason}
          </p>
          <ScreeningResults s={s} />
          {s.confirmed ? (
            <p className="muted">
              Confermato «{s.confirmedLabel}»{s.confirmedBy ? ` da ${s.confirmedBy}` : ''}
              {s.confirmNote ? `: ${s.confirmNote}` : ''}
              {s.confirmDocument && (
                <>
                  {' '}
                  · <DocLink doc={s.confirmDocument} />
                </>
              )}
            </p>
          ) : (
            canManage && (
              <form
                className="form"
                aria-label={`Conferma il regime di ${site.name}`}
                onSubmit={(e) => {
                  e.preventDefault();
                  confirm.mutate(s.id);
                }}
              >
                <label>
                  Regime confermato
                  <select value={regime} onChange={(e) => setRegime(e.target.value as WasteRegime)}>
                    {REGIMES.map((r) => (
                      <option key={r} value={r}>
                        {WASTE_REGIME_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Su che cosa si basa la conferma
                  <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
                <DocSelect
                  label="Documento (facoltativo)"
                  value={documentId}
                  onChange={setDocumentId}
                  archive={archive}
                />
                <button type="submit" disabled={note.trim().length < 3 || confirm.isPending}>
                  Conferma il regime
                </button>
                {confirm.isError && <Problem error={confirm.error} />}
              </form>
            )
          )}
        </>
      ) : (
        <p className="muted">Nessuna verifica ancora.</p>
      )}
      {canManage && (
        <button
          type="button"
          className="secondary"
          disabled={run.isPending}
          onClick={() => run.mutate()}
        >
          {s ? 'Rifai la verifica' : 'Fai la verifica'}
        </button>
      )}
      {run.isError && <Problem error={run.error} />}
    </li>
  );
}

// --- sites --------------------------------------------------------------------------------------

type SiteDraft = {
  name: string;
  address: string;
  municipality: string;
  province: string;
  region: string;
  registeredOffice: boolean;
  storage: string;
  storageCriterion: string;
  employees: string;
  notes: string;
};

const EMPTY_SITE: SiteDraft = {
  name: '',
  address: '',
  municipality: '',
  province: '',
  region: '',
  registeredOffice: false,
  storage: '',
  storageCriterion: '',
  employees: '',
  notes: '',
};

function siteDraft(s: WasteSite): SiteDraft {
  return {
    name: s.name,
    address: s.address ?? '',
    municipality: s.municipality ?? '',
    province: s.province ?? '',
    region: s.region ?? '',
    registeredOffice: s.registeredOffice,
    storage: s.storage ?? '',
    storageCriterion: s.storageCriterion ?? '',
    employees: s.employees === null ? '' : String(s.employees),
    notes: s.notes ?? '',
  };
}

function SitesTab({ data, canManage }: { data: WasteOverview; canManage: boolean }) {
  const { base } = useWasteScope();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [d, setD] = useState<SiteDraft>(EMPTY_SITE);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['waste', base] });
  const save = useMutation({
    mutationFn: () =>
      api(editing ? `${base}/sites/${editing}` : `${base}/sites`, {
        method: editing ? 'PUT' : 'POST',
        body: {
          name: d.name,
          address: d.address.trim() || null,
          municipality: d.municipality.trim() || null,
          province: d.province.trim() || null,
          region: d.region || null,
          registeredOffice: d.registeredOffice,
          storage: d.storage.trim() || null,
          storageCriterion: d.storageCriterion || null,
          employees: d.employees.trim() ? Number(d.employees) : null,
          notes: d.notes.trim() || null,
        },
      }),
    onSuccess: async () => {
      setD(EMPTY_SITE);
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) => api(`${base}/sites/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const set = (k: keyof SiteDraft) => (e: { target: { value: string } }) =>
    setD({ ...d, [k]: e.target.value });
  return (
    <>
      <ul className="list cards">
        {data.sites.map((s) => (
          <li key={s.id} className="card">
            <p>
              <strong>{s.name}</strong> {s.registeredOffice ? '· sede legale ' : ''}
              {s.archivedAt ? <span className="badge">Archiviata</span> : regimeBadge(s.regime)}
            </p>
            <p className="muted">
              {[s.address, s.municipality, s.province].filter(Boolean).join(', ') ||
                'Senza indirizzo'}
              {` · ${s.types} tipologie`}
              {s.employees !== null ? ` · ${s.employees} addetti` : ''}
            </p>
            {s.storage && <p className="muted">Deposito: {s.storage}</p>}
            {canManage && !s.archivedAt && (
              <p className="actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setEditing(s.id);
                    setD(siteDraft(s));
                  }}
                >
                  Modifica
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={archive.isPending}
                  onClick={() => archive.mutate(s.id)}
                >
                  Archivia
                </button>
              </p>
            )}
          </li>
        ))}
      </ul>
      {archive.isError && <Problem error={archive.error} />}
      {canManage && (
        <form
          className="card form"
          aria-labelledby="waste-site-form"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2 id="waste-site-form">{editing ? 'Modifica la sede' : 'Nuova sede'}</h2>
          <label>
            Nome della sede
            <input maxLength={200} value={d.name} onChange={set('name')} />
          </label>
          <label>
            Indirizzo
            <input maxLength={500} value={d.address} onChange={set('address')} />
          </label>
          <label>
            Comune
            <input maxLength={120} value={d.municipality} onChange={set('municipality')} />
          </label>
          <label>
            Provincia (sigla)
            <input
              maxLength={2}
              value={d.province}
              onChange={(e) => setD({ ...d, province: e.target.value.toUpperCase() })}
            />
          </label>
          <label>
            Regione
            <select value={d.region} onChange={set('region')}>
              <option value="">—</option>
              {data.regions.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={d.registeredOffice}
              onChange={(e) => setD({ ...d, registeredOffice: e.target.checked })}
            />
            È la sede legale
          </label>
          <label>
            Addetti della sede
            <input inputMode="numeric" value={d.employees} onChange={set('employees')} />
          </label>
          <label>
            Deposito temporaneo: dove e come
            <textarea rows={2} value={d.storage} onChange={set('storage')} />
          </label>
          <label>
            Criterio del deposito temporaneo
            <select value={d.storageCriterion} onChange={set('storageCriterion')}>
              <option value="">—</option>
              <option value="TIME">Temporale (avvio a recupero o smaltimento ogni 3 mesi)</option>
              <option value="QUANTITY">Quantitativo</option>
            </select>
          </label>
          <label>
            Note
            <textarea rows={2} value={d.notes} onChange={set('notes')} />
          </label>
          <p className="actions">
            <button type="submit" disabled={d.name.trim().length < 2 || save.isPending}>
              {editing ? 'Salva la sede' : 'Aggiungi la sede'}
            </button>
            {editing && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setEditing(null);
                  setD(EMPTY_SITE);
                }}
              >
                Annulla
              </button>
            )}
          </p>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </>
  );
}

// --- waste types --------------------------------------------------------------------------------

type TypeDraft = {
  catalogId: string;
  siteId: string;
  description: string;
  origin: string;
  physicalState: string;
  proposedEer: string;
  destinationOp: string;
};

const EMPTY_TYPE: TypeDraft = {
  catalogId: '',
  siteId: '',
  description: '',
  origin: '',
  physicalState: '',
  proposedEer: '',
  destinationOp: '',
};

function TypesTab({
  data,
  canManage,
  archive,
}: {
  data: WasteOverview;
  canManage: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const { base } = useWasteScope();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const types = useQuery({
    queryKey: ['waste', base, 'types'],
    queryFn: () => api<WasteType[]>(`${base}/types`),
  });
  const [d, setD] = useState<TypeDraft>(EMPTY_TYPE);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['waste', base] });
  const save = useMutation({
    mutationFn: () =>
      api(editing ? `${base}/types/${editing}` : `${base}/types`, {
        method: editing ? 'PUT' : 'POST',
        body: {
          ...(editing ? {} : { catalogId: d.catalogId || null }),
          siteId: d.siteId || null,
          description: d.description.trim() || undefined,
          origin: d.origin.trim() || null,
          physicalState: d.physicalState || null,
          proposedEer: d.proposedEer.trim() || null,
          destinationOp: d.destinationOp.trim() || null,
        },
      }),
    onSuccess: async () => {
      setD(EMPTY_TYPE);
      setEditing(null);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`${base}/types/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const set = (k: keyof TypeDraft) => (e: { target: { value: string } }) =>
    setD({ ...d, [k]: e.target.value });
  const sites = data.sites.filter((s) => !s.archivedAt);
  const chosen = data.catalog.find((c) => c.id === d.catalogId);
  return (
    <>
      <p className="muted">
        {data.counts.types} tipologie · {data.counts.toConfirm} con il codice EER da confermare
      </p>
      {types.isError && <Problem error={types.error} />}
      <ul className="list cards">
        {(types.data ?? []).map((t) => (
          <li key={t.id} className="card">
            <p>
              <strong>{t.description}</strong>{' '}
              {t.archivedAt ? (
                <span className="badge">Archiviata</span>
              ) : t.confirmed ? (
                <span className="badge">
                  EER {t.eerCode}
                  {t.hazardous ? ' · pericoloso' : ''}
                </span>
              ) : (
                <span className="badge warn">
                  {t.proposedEer ? `EER proposto ${t.proposedEer}` : 'EER mancante'}
                </span>
              )}
            </p>
            <p className="muted">
              {[
                t.siteName,
                t.physicalStateLabel,
                t.origin,
                t.destinationOp ? `destino ${t.destinationOp}` : null,
                t.hazardClasses.length ? t.hazardClasses.join(', ') : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {t.catalogNote && <p className="muted">Attenzione: {t.catalogNote}</p>}
            {t.confirmed && (
              <p className="muted">
                Confermato{t.confirmedBy ? ` da ${t.confirmedBy}` : ''}
                {t.confirmedAt ? ` il ${when(t.confirmedAt)}` : ''}: {t.confirmNote}
                {t.analysisDocument && (
                  <>
                    {' '}
                    · <DocLink doc={t.analysisDocument} />
                  </>
                )}
                {t.analysisOn ? ` (analisi del ${italianDate(t.analysisOn)})` : ''}
              </p>
            )}
            {t.warnings.length > 0 && (
              <ul className="list">
                {t.warnings.map((w) => (
                  <li key={w} className="warn">
                    {w}
                  </li>
                ))}
              </ul>
            )}
            {canManage && !t.archivedAt && (
              <p className="actions">
                <button type="button" onClick={() => setConfirming(t.id)}>
                  {t.confirmed ? 'Conferma di nuovo' : 'Conferma il codice'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setEditing(t.id);
                    setD({
                      catalogId: t.catalogId ?? '',
                      siteId: t.siteId ?? '',
                      description: t.description,
                      origin: t.origin ?? '',
                      physicalState: t.physicalState ?? '',
                      proposedEer: t.proposedEer ?? '',
                      destinationOp: t.destinationOp ?? '',
                    });
                  }}
                >
                  Modifica
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(t.id)}
                >
                  Archivia
                </button>
              </p>
            )}
            {confirming === t.id && (
              <ConfirmType type={t} archive={archive} onDone={() => setConfirming(null)} />
            )}
          </li>
        ))}
      </ul>
      {remove.isError && <Problem error={remove.error} />}
      {canManage && (
        <form
          className="card form"
          aria-labelledby="waste-type-form"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2 id="waste-type-form">{editing ? 'Modifica la tipologia' : 'Nuova tipologia'}</h2>
          {!editing && (
            <label>
              Rifiuto tipico del settore (facoltativo)
              <select
                value={d.catalogId}
                onChange={(e) => {
                  const c = data.catalog.find((x) => x.id === e.target.value);
                  setD({
                    ...d,
                    catalogId: e.target.value,
                    description: c ? c.label : d.description,
                    proposedEer: c ? c.eer : d.proposedEer,
                    physicalState: c ? c.physicalState : d.physicalState,
                  });
                }}
              >
                <option value="">— scrivo io —</option>
                {data.catalog.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} ({c.eer})
                  </option>
                ))}
              </select>
            </label>
          )}
          {chosen?.note && <p className="muted">Attenzione: {chosen.note}</p>}
          <label>
            Descrizione
            <input maxLength={500} value={d.description} onChange={set('description')} />
          </label>
          <label>
            Sede
            <select value={d.siteId} onChange={set('siteId')}>
              <option value="">—</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Attività di origine
            <input maxLength={500} value={d.origin} onChange={set('origin')} />
          </label>
          <label>
            Stato fisico
            <select value={d.physicalState} onChange={set('physicalState')}>
              <option value="">—</option>
              {STATES.map((s) => (
                <option key={s} value={s}>
                  {WASTE_PHYSICAL_STATE_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Codice EER proposto (da confermare; «*» se pericoloso)
            <input maxLength={20} value={d.proposedEer} onChange={set('proposedEer')} />
          </label>
          <label>
            Operazione di destino abituale (R1…R13, D1…D15)
            <input
              maxLength={5}
              value={d.destinationOp}
              onChange={(e) => setD({ ...d, destinationOp: e.target.value.toUpperCase() })}
            />
          </label>
          <p className="actions">
            <button type="submit" disabled={save.isPending}>
              {editing ? 'Salva la tipologia' : 'Aggiungi la tipologia'}
            </button>
            {editing && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setEditing(null);
                  setD(EMPTY_TYPE);
                }}
              >
                Annulla
              </button>
            )}
          </p>
          {editing && (
            <p className="muted">
              Se cambi descrizione, origine, stato fisico o codice proposto, la conferma del codice
              va rifatta.
            </p>
          )}
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </>
  );
}

function ConfirmType({
  type: t,
  archive,
  onDone,
}: {
  type: WasteType;
  archive: ArchiveDocument[] | null;
  onDone: () => void;
}) {
  const { base } = useWasteScope();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [eer, setEer] = useState(t.eerCode ?? t.proposedEer ?? '');
  const [classes, setClasses] = useState(t.hazardClasses.join(', '));
  const [note, setNote] = useState('');
  const [documentId, setDocumentId] = useState(t.analysisDocument?.id ?? '');
  const [analysisOn, setAnalysisOn] = useState(t.analysisOn ?? '');
  const confirm = useMutation({
    mutationFn: () =>
      api(`${base}/types/${t.id}/confirm`, {
        method: 'POST',
        body: {
          eerCode: eer,
          hazardClasses: list(classes).map((c) => c.toUpperCase()),
          note,
          analysisDocumentId: documentId || null,
          analysisOn: analysisOn || null,
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['waste', base] });
      onDone();
    },
  });
  const hazardous = eer.trim().endsWith('*');
  return (
    <form
      className="form"
      aria-label={`Conferma il codice di ${t.description}`}
      onSubmit={(e) => {
        e.preventDefault();
        confirm.mutate();
      }}
    >
      <label>
        Codice EER confermato
        <input maxLength={20} value={eer} onChange={(e) => setEer(e.target.value)} />
      </label>
      <p className="muted">
        {hazardous ? 'Con «*»: rifiuto pericoloso.' : 'Senza «*»: rifiuto non pericoloso.'}
      </p>
      {hazardous && (
        <label>
          Caratteristiche di pericolo (es. HP5, HP14)
          <input value={classes} onChange={(e) => setClasses(e.target.value)} />
        </label>
      )}
      <label>
        Su che cosa si basa (analisi, scheda di sicurezza, indicazione del consulente…)
        <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <DocSelect
        label="Analisi o scheda di sicurezza"
        value={documentId}
        onChange={setDocumentId}
        archive={archive}
      />
      <label>
        Data dell’analisi
        <input type="date" value={analysisOn} onChange={(e) => setAnalysisOn(e.target.value)} />
      </label>
      <p className="actions">
        <button type="submit" disabled={note.trim().length < 3 || confirm.isPending}>
          Conferma
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Annulla
        </button>
      </p>
      {confirm.isError && <Problem error={confirm.error} />}
    </form>
  );
}

// --- transporters, plants, circuits -------------------------------------------------------------

type PartnerDraft = {
  kind: WastePartnerKind;
  name: string;
  vatNumber: string;
  address: string;
  alboNumber: string;
  alboCategories: string;
  alboExpiresOn: string;
  authorizationNumber: string;
  authorizationAuthority: string;
  authorizationExpiresOn: string;
  operations: string;
  acceptedEer: string;
  agreementNumber: string;
  agreementExpiresOn: string;
  documentId: string;
  notes: string;
};

const EMPTY_PARTNER: PartnerDraft = {
  kind: 'TRANSPORTER',
  name: '',
  vatNumber: '',
  address: '',
  alboNumber: '',
  alboCategories: '',
  alboExpiresOn: '',
  authorizationNumber: '',
  authorizationAuthority: '',
  authorizationExpiresOn: '',
  operations: '',
  acceptedEer: '',
  agreementNumber: '',
  agreementExpiresOn: '',
  documentId: '',
  notes: '',
};

function partnerDraft(p: WastePartner): PartnerDraft {
  return {
    kind: p.kind,
    name: p.name,
    vatNumber: p.vatNumber ?? '',
    address: p.address ?? '',
    alboNumber: p.alboNumber ?? '',
    alboCategories: p.alboCategories.join(', '),
    alboExpiresOn: p.alboExpiresOn ?? '',
    authorizationNumber: p.authorizationNumber ?? '',
    authorizationAuthority: p.authorizationAuthority ?? '',
    authorizationExpiresOn: p.authorizationExpiresOn ?? '',
    operations: p.operations.join(', '),
    acceptedEer: p.acceptedEer.join('; '),
    agreementNumber: p.agreementNumber ?? '',
    agreementExpiresOn: p.agreementExpiresOn ?? '',
    documentId: p.document?.id ?? '',
    notes: p.notes ?? '',
  };
}

function PartnersTab({
  canManage,
  archive,
}: {
  canManage: boolean;
  archive: ArchiveDocument[] | null;
}) {
  const { base } = useWasteScope();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const partners = useQuery({
    queryKey: ['waste', base, 'partners'],
    queryFn: () => api<WastePartner[]>(`${base}/partners`),
  });
  const [d, setD] = useState<PartnerDraft>(EMPTY_PARTNER);
  const [editing, setEditing] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['waste', base] });
  const opt = (v: string) => v.trim() || null;
  const save = useMutation({
    mutationFn: () =>
      api(editing ? `${base}/partners/${editing}` : `${base}/partners`, {
        method: editing ? 'PUT' : 'POST',
        body: {
          kind: d.kind,
          name: d.name,
          vatNumber: opt(d.vatNumber),
          address: opt(d.address),
          alboNumber: opt(d.alboNumber),
          alboCategories: list(d.alboCategories).map((c) => c.toUpperCase()),
          alboExpiresOn: d.alboExpiresOn || null,
          authorizationNumber: opt(d.authorizationNumber),
          authorizationAuthority: opt(d.authorizationAuthority),
          authorizationExpiresOn: d.authorizationExpiresOn || null,
          operations: list(d.operations).map((c) => c.toUpperCase()),
          acceptedEer: list(d.acceptedEer),
          agreementNumber: opt(d.agreementNumber),
          agreementExpiresOn: d.agreementExpiresOn || null,
          documentId: d.documentId || null,
          notes: opt(d.notes),
        },
      }),
    onSuccess: async () => {
      setD(EMPTY_PARTNER);
      setEditing(null);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`${base}/partners/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const set = (k: keyof PartnerDraft) => (e: { target: { value: string } }) =>
    setD({ ...d, [k]: e.target.value });
  const carrier = d.kind === 'TRANSPORTER' || d.kind === 'INTERMEDIARY';
  const plant = d.kind === 'PLANT' || d.kind === 'COLLECTION_CENTER';
  return (
    <>
      <p className="muted">
        I dati da controllare prima di ogni spedizione: iscrizione all’Albo gestori ambientali,
        autorizzazioni, codici accettati e convenzioni. Le date scadute o vicine sono segnalate.
      </p>
      {partners.isError && <Problem error={partners.error} />}
      <ul className="list cards">
        {(partners.data ?? []).map((p) => (
          <li key={p.id} className="card">
            <p>
              <strong>{p.name}</strong> · {p.kindLabel}{' '}
              {p.archivedAt && <span className="badge">Archiviato</span>}
            </p>
            <p className="muted">
              {[
                p.vatNumber,
                p.alboNumber
                  ? `Albo ${p.alboNumber}${p.alboCategories.length ? ` (cat. ${p.alboCategories.join(', ')})` : ''}`
                  : null,
                p.alboExpiresOn ? `scade il ${italianDate(p.alboExpiresOn)}` : null,
                p.authorizationNumber ? `Autorizzazione ${p.authorizationNumber}` : null,
                p.authorizationExpiresOn
                  ? `scade il ${italianDate(p.authorizationExpiresOn)}`
                  : null,
                p.operations.length ? `operazioni ${p.operations.join(', ')}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {p.acceptedEer.length > 0 && (
              <p className="muted">Codici accettati: {p.acceptedEer.join(', ')}</p>
            )}
            {p.document && (
              <p className="muted">
                Documento: <DocLink doc={p.document} />
              </p>
            )}
            {p.warnings.length > 0 && (
              <ul className="list">
                {p.warnings.map((w) => (
                  <li key={w} className="warn">
                    {w}
                  </li>
                ))}
              </ul>
            )}
            {canManage && !p.archivedAt && (
              <p className="actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setEditing(p.id);
                    setD(partnerDraft(p));
                  }}
                >
                  Modifica
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(p.id)}
                >
                  Archivia
                </button>
              </p>
            )}
          </li>
        ))}
      </ul>
      {remove.isError && <Problem error={remove.error} />}
      {canManage && (
        <form
          className="card form"
          aria-labelledby="waste-partner-form"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2 id="waste-partner-form">{editing ? 'Modifica il soggetto' : 'Nuovo soggetto'}</h2>
          <label>
            Tipo
            <select
              value={d.kind}
              onChange={(e) => setD({ ...d, kind: e.target.value as WastePartnerKind })}
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {WASTE_PARTNER_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Nome o ragione sociale
            <input maxLength={500} value={d.name} onChange={set('name')} />
          </label>
          <label>
            Partita IVA o codice fiscale
            <input maxLength={20} value={d.vatNumber} onChange={set('vatNumber')} />
          </label>
          <label>
            Indirizzo
            <input maxLength={500} value={d.address} onChange={set('address')} />
          </label>
          {carrier && (
            <>
              <label>
                Iscrizione all’Albo gestori ambientali (numero)
                <input maxLength={60} value={d.alboNumber} onChange={set('alboNumber')} />
              </label>
              <label>
                Categorie dell’Albo (es. 4C, 5F, 2-bis)
                <input value={d.alboCategories} onChange={set('alboCategories')} />
              </label>
              <label>
                Scadenza dell’iscrizione
                <input type="date" value={d.alboExpiresOn} onChange={set('alboExpiresOn')} />
              </label>
            </>
          )}
          {plant && (
            <>
              <label>
                Autorizzazione (numero)
                <input
                  maxLength={120}
                  value={d.authorizationNumber}
                  onChange={set('authorizationNumber')}
                />
              </label>
              <label>
                Ente che autorizza
                <input
                  maxLength={200}
                  value={d.authorizationAuthority}
                  onChange={set('authorizationAuthority')}
                />
              </label>
              <label>
                Scadenza dell’autorizzazione
                <input
                  type="date"
                  value={d.authorizationExpiresOn}
                  onChange={set('authorizationExpiresOn')}
                />
              </label>
              <label>
                Operazioni (es. R13, D15)
                <input value={d.operations} onChange={set('operations')} />
              </label>
              <label>
                Codici EER accettati (separati da «;»)
                <textarea rows={2} value={d.acceptedEer} onChange={set('acceptedEer')} />
              </label>
            </>
          )}
          {(d.kind === 'CIRCUIT' || d.kind === 'COLLECTION_CENTER') && (
            <>
              <label>
                Convenzione o adesione (numero)
                <input
                  maxLength={120}
                  value={d.agreementNumber}
                  onChange={set('agreementNumber')}
                />
              </label>
              <label>
                Scadenza della convenzione
                <input
                  type="date"
                  value={d.agreementExpiresOn}
                  onChange={set('agreementExpiresOn')}
                />
              </label>
            </>
          )}
          <DocSelect
            label="Documento (iscrizione, autorizzazione, convenzione)"
            value={d.documentId}
            onChange={(v) => setD({ ...d, documentId: v })}
            archive={archive}
          />
          <label>
            Note
            <textarea rows={2} value={d.notes} onChange={set('notes')} />
          </label>
          <p className="actions">
            <button type="submit" disabled={d.name.trim().length < 2 || save.isPending}>
              {editing ? 'Salva' : 'Aggiungi'}
            </button>
            {editing && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setEditing(null);
                  setD(EMPTY_PARTNER);
                }}
              >
                Annulla
              </button>
            )}
          </p>
          {save.isError && <Problem error={save.error} />}
        </form>
      )}
    </>
  );
}

// --- Fase 7B-3: through a delegation ------------------------------------------------------------

/** The waste of a company assisted by a CAA or a consultant, with the delegation «rifiuti». */
export function DelegatedWastePage({ me }: { me: Me }) {
  const { grantId = '' } = useParams();
  const { api } = useSession();
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const grant = grants.data?.find((g) => g.id === grantId);
  if (grants.isError) return <Problem error={grants.error} />;
  if (!grants.data) return <p className="muted">Carico la delega…</p>;
  if (!grant?.waste) {
    return (
      <>
        <p>
          <Link to="/deleghe">← Deleghe</Link>
        </p>
        <p className="muted">Questa delega non comprende i rifiuti.</p>
      </>
    );
  }
  const scope: WasteScope = {
    base: `/grants/${grantId}/waste`,
    archive: grant.documents ? `/grants/${grantId}/documents` : null,
    docLink: (id) =>
      grant.documents ? `/deleghe/${grantId}/archivio/${id}` : `/deleghe/${grantId}/rifiuti`,
    canManage: grant.operations.includes('UPDATE'),
    canExport: grant.operations.includes('EXPORT'),
    delegatedFor: grant.grantor.name,
  };
  return (
    <WasteScopeContext.Provider value={scope}>
      <WastePage me={me} />
    </WasteScopeContext.Provider>
  );
}
