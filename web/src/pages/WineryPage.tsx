import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';

import { allowsAll, type Me } from '../api/client';
import { italianDate } from '../api/land';
import {
  litersText,
  WITH_DENOMINATION,
  type OpeningStock,
  type WineColor,
  type WineProduct,
  type WineProductCategory,
  type Winery,
  type WineryOverview,
  type WineVessel,
  type WineVesselKind,
} from '../api/winery';
import { useSession } from '../session/session';

import {
  orNull,
  Problem,
  useWineryRefresh,
  useWineryScope,
  Warnings,
  WineryScopeContext,
  type WineryScope,
} from './winery-scope';
import { ExportsTab } from './WineryExports';
import { OperationsTab, useLedger } from './WineryOperations';

import type { ReceivedGrant } from '../api/delegations';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7D-1 (AGR-04): the cellar. The cellars with their codes, the vessels, the products and the
 * stock the register starts from. A delegation that covers «Cantina» opens the same page for a CAA
 * or a consultant (UPDATE to write).
 */

type Tab = 'wineries' | 'vessels' | 'products' | 'opening' | 'operations' | 'exports';
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'wineries', label: 'Cantine' },
  { id: 'vessels', label: 'Vasi vinari' },
  { id: 'products', label: 'Prodotti' },
  { id: 'opening', label: 'Giacenza iniziale' },
  { id: 'operations', label: 'Operazioni' },
  { id: 'exports', label: 'Export' },
];

export function WineryPage({ me }: { me: Me }) {
  const scope = useWineryScope();
  const { api } = useSession();
  const canManage = scope.delegatedFor ? scope.canManage : allowsAll(me, 'winery.manage');
  const canExport = scope.delegatedFor ? scope.canExport : allowsAll(me, 'winery.export');
  const [tab, setTab] = useState<Tab>('wineries');
  const [selected, setSelected] = useState('');
  const overview = useQuery({
    queryKey: ['winery', scope.base, 'overview'],
    queryFn: () => api<WineryOverview>(scope.base),
  });
  const data = overview.data;
  const active = data?.wineries.filter((w) => !w.archivedAt) ?? [];
  const current = active.find((w) => w.id === selected) ?? active[0] ?? null;

  return (
    <WineryScopeContext.Provider value={{ ...scope, canManage, canExport }}>
      {scope.delegatedFor && (
        <p>
          <Link to="/deleghe">← Deleghe</Link>
        </p>
      )}
      <h1>
        Cantina e registri vitivinicoli{scope.delegatedFor ? ` per ${scope.delegatedFor}` : ''}
      </h1>
      <p className="muted">
        {data?.limits ?? 'Registro interno di cantina: non invia nulla al SIAN.'}
      </p>
      {data?.deadlines && data.deadlines.length > 0 && (
        <section aria-label="Scadenze vitivinicole" className="notice">
          <h2>Scadenze vitivinicole</h2>
          <ul>
            {data.deadlines.map((d) => (
              <li key={d.id}>
                {italianDate(d.dueDate)} · {d.title}
                {d.certainty === 'TO_VERIFY' && ' · da verificare'}
                {d.notes && <small className="muted"> — {d.notes}</small>}
              </li>
            ))}
          </ul>
          <p>
            <Link to="/scadenze">Tutte le scadenze</Link>
          </p>
        </section>
      )}
      <div className="actions section-tabs" role="group" aria-label="Sezioni della cantina">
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
      {data && tab === 'wineries' && <WineriesTab data={data} />}
      {data && tab === 'products' && <ProductsTab data={data} />}
      {data && tab !== 'wineries' && tab !== 'products' && !current && (
        <p className="muted">Aggiungi prima una cantina.</p>
      )}
      {data && tab !== 'wineries' && tab !== 'products' && current && (
        <>
          {active.length > 1 && (
            <label>
              Cantina
              <select value={current.id} onChange={(e) => setSelected(e.target.value)}>
                {active.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tab === 'vessels' && <VesselsTab winery={current} data={data} />}
          {tab === 'opening' && <OpeningTab winery={current} data={data} />}
          {tab === 'operations' && <OperationsTab winery={current} data={data} />}
          {tab === 'exports' && <ExportsTab winery={current} />}
        </>
      )}
    </WineryScopeContext.Provider>
  );
}

// --- cellars ---------------------------------------------------------------------------------------

type WineryForm = {
  name: string;
  address: string;
  municipality: string;
  province: string;
  icqrfCode: string;
  sianCode: string;
  registerStartOn: string;
  notes: string;
};

const emptyWinery: WineryForm = {
  name: '',
  address: '',
  municipality: '',
  province: '',
  icqrfCode: '',
  sianCode: '',
  registerStartOn: '',
  notes: '',
};

function wineryForm(w: Winery): WineryForm {
  return {
    name: w.name,
    address: w.address ?? '',
    municipality: w.municipality ?? '',
    province: w.province ?? '',
    icqrfCode: w.icqrfCode ?? '',
    sianCode: w.sianCode ?? '',
    registerStartOn: w.registerStartOn ?? '',
    notes: w.notes ?? '',
  };
}

function WineriesTab({ data }: { data: WineryOverview }) {
  const { base, canManage } = useWineryScope();
  const { api } = useSession();
  const refresh = useWineryRefresh();
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<WineryForm>(emptyWinery);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name,
        address: orNull(form.address),
        municipality: orNull(form.municipality),
        province: orNull(form.province),
        icqrfCode: orNull(form.icqrfCode),
        sianCode: orNull(form.sianCode),
        registerStartOn: orNull(form.registerStartOn),
        notes: orNull(form.notes),
      };
      return editing && editing !== 'new'
        ? api(`${base}/wineries/${editing}`, { method: 'PUT', body })
        : api(`${base}/wineries`, { method: 'POST', body });
    },
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) => api(`${base}/wineries/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const set = (k: keyof WineryForm) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <section>
      <h2>Cantine</h2>
      {data.wineries.length === 0 && (
        <p className="muted">Nessuna cantina: aggiungi dove vinifichi e conservi.</p>
      )}
      {data.wineries.map((w) => (
        <article key={w.id} className="card">
          <h3>
            {w.name} {w.archivedAt && <span className="badge">Archiviata</span>}
          </h3>
          <p className="muted">
            {[w.address, w.municipality, w.province].filter(Boolean).join(', ') || '—'}
          </p>
          <p>
            Codice ICQRF: {w.icqrfCode ?? '—'} · Codice SIAN: {w.sianCode ?? '—'}
          </p>
          <p>
            Inizio del registro: {w.registerStartOn ? italianDate(w.registerStartOn) : '—'} ·{' '}
            {w.vessels.filter((v) => !v.retiredAt).length} vasi
          </p>
          <Warnings items={w.warnings} />
          {canManage && !w.archivedAt && (
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setForm(wineryForm(w));
                  setEditing(w.id);
                }}
              >
                Modifica
              </button>
              <button
                type="button"
                className="secondary"
                disabled={archive.isPending}
                onClick={() => archive.mutate(w.id)}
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
            setForm(emptyWinery);
            setEditing('new');
          }}
        >
          Aggiungi cantina
        </button>
      )}
      {canManage && editing !== null && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <h3>{editing === 'new' ? 'Nuova cantina' : 'Modifica cantina'}</h3>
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
            Codice ICQRF (come nel SIAN)
            <input value={form.icqrfCode} onChange={set('icqrfCode')} maxLength={40} />
          </label>
          <label>
            Codice SIAN della cantina
            <input value={form.sianCode} onChange={set('sianCode')} maxLength={40} />
          </label>
          <label>
            Inizio del registro in SinfonIA
            <input type="date" value={form.registerStartOn} onChange={set('registerStartOn')} />
          </label>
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

// --- vessels ---------------------------------------------------------------------------------------

type VesselForm = {
  code: string;
  kind: WineVesselKind;
  material: string;
  capacityLiters: string;
  notes: string;
};

const emptyVessel: VesselForm = {
  code: '',
  kind: 'TANK',
  material: '',
  capacityLiters: '',
  notes: '',
};

function VesselsTab({ winery, data }: { winery: Winery; data: WineryOverview }) {
  const { base, canManage } = useWineryScope();
  const { api } = useSession();
  const refresh = useWineryRefresh();
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<VesselForm>(emptyVessel);
  const [retiring, setRetiring] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const kinds = new Map(data.catalog.vesselKinds.map((k) => [k.value, k.label]));
  const ledger = useLedger(winery.id);
  const balance = new Map(ledger.data?.balances.vessels.map((b) => [b.vesselId, b]) ?? []);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        code: form.code,
        kind: form.kind,
        material: orNull(form.material),
        capacityLiters: form.capacityLiters,
        notes: orNull(form.notes),
      };
      return editing && editing !== 'new'
        ? api(`${base}/vessels/${editing}`, { method: 'PUT', body })
        : api(`${base}/wineries/${winery.id}/vessels`, { method: 'POST', body });
    },
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });
  const retire = useMutation({
    mutationFn: (id: string) =>
      api(`${base}/vessels/${id}/retire`, { method: 'POST', body: { reason } }),
    onSuccess: async () => {
      setRetiring(null);
      setReason('');
      await refresh();
    },
  });
  const set = (k: keyof VesselForm) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const edit = (v: WineVessel) => {
    setForm({
      code: v.code,
      kind: v.kind,
      material: v.material ?? '',
      capacityLiters: v.capacityLiters.replace('.', ','),
      notes: v.notes ?? '',
    });
    setEditing(v.id);
  };

  return (
    <section>
      <h2>Vasi vinari – {winery.name}</h2>
      {winery.vessels.length === 0 && <p className="muted">Nessun vaso in questa cantina.</p>}
      {winery.vessels.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Codice</th>
              <th>Tipo</th>
              <th>Capacità</th>
              <th>Giacenza iniziale</th>
              <th>Contenuto oggi</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {winery.vessels.map((v) => (
              <tr key={v.id}>
                <td>
                  {v.code} {v.retiredAt && <span className="badge">Dismesso</span>}
                  {v.retiredReason && <div className="muted">{v.retiredReason}</div>}
                </td>
                <td>
                  {kinds.get(v.kind) ?? v.kind}
                  {v.material && <div className="muted">{v.material}</div>}
                </td>
                <td>{litersText(v.capacityLiters)}</td>
                <td>
                  {v.opening ? `${litersText(v.opening.liters)} · ${v.opening.productName}` : '—'}
                  <Warnings items={v.warnings} />
                </td>
                <td>
                  {(() => {
                    const b = balance.get(v.id);
                    if (!b) return '—';
                    if (b.liters === '0.00') return <span className="muted">Vuoto</span>;
                    return (
                      <span className={b.liters.startsWith('-') ? 'warn' : undefined}>
                        {litersText(b.liters)}
                        {b.productName ? ` · ${b.productName}` : ''}
                      </span>
                    );
                  })()}
                </td>
                <td>
                  {canManage && !v.retiredAt && (
                    <div className="actions">
                      <button type="button" className="secondary" onClick={() => edit(v)}>
                        Modifica
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setRetiring(v.id);
                          setReason('');
                        }}
                      >
                        Dismetti
                      </button>
                    </div>
                  )}
                  {retiring === v.id && (
                    <form
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        retire.mutate(v.id);
                      }}
                    >
                      <label>
                        Motivo della dismissione
                        <input
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          required
                          maxLength={500}
                        />
                      </label>
                      {retire.isError && <Problem error={retire.error} />}
                      <div className="actions">
                        <button type="submit" disabled={retire.isPending}>
                          Conferma
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setRetiring(null)}
                        >
                          Annulla
                        </button>
                      </div>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canManage && editing === null && (
        <button
          type="button"
          onClick={() => {
            setForm(emptyVessel);
            setEditing('new');
          }}
        >
          Aggiungi vaso
        </button>
      )}
      {canManage && editing !== null && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <h3>{editing === 'new' ? 'Nuovo vaso' : 'Modifica vaso'}</h3>
          <label>
            Codice (come sul vaso)
            <input value={form.code} onChange={set('code')} required maxLength={40} />
          </label>
          <label>
            Tipo
            <select value={form.kind} onChange={set('kind')}>
              {data.catalog.vesselKinds.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Materiale
            <input value={form.material} onChange={set('material')} maxLength={80} />
          </label>
          <label>
            Capacità in litri
            <input
              value={form.capacityLiters}
              onChange={set('capacityLiters')}
              required
              inputMode="decimal"
              maxLength={14}
            />
          </label>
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

// --- products --------------------------------------------------------------------------------------

type ProductForm = {
  name: string;
  category: WineProductCategory;
  denomination: string;
  vintage: string;
  varieties: string;
  color: WineColor | '';
  organic: boolean;
  notes: string;
  yieldThreshold: string;
};

const emptyProduct: ProductForm = {
  name: '',
  category: 'WINE',
  denomination: '',
  vintage: '',
  varieties: '',
  color: '',
  organic: false,
  notes: '',
  yieldThreshold: '',
};

function productForm(p: WineProduct): ProductForm {
  return {
    name: p.name,
    category: p.category,
    denomination: p.denomination ?? '',
    vintage: p.vintage === null ? '' : String(p.vintage),
    varieties: p.varieties.join(', '),
    color: p.color ?? '',
    organic: p.organic,
    notes: p.notes ?? '',
    yieldThreshold: p.yieldThreshold ? p.yieldThreshold.replace(/\.00$/, '').replace('.', ',') : '',
  };
}

function ProductsTab({ data }: { data: WineryOverview }) {
  const { base, canManage } = useWineryScope();
  const { api } = useSession();
  const refresh = useWineryRefresh();
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<ProductForm>(emptyProduct);
  const categories = new Map(data.catalog.categories.map((c) => [c.value, c.label]));
  const colors = new Map(data.catalog.colors.map((c) => [c.value, c.label]));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name,
        category: form.category,
        denomination: WITH_DENOMINATION.includes(form.category) ? orNull(form.denomination) : null,
        vintage: form.vintage.trim() ? Number(form.vintage) : null,
        varieties: form.varieties
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean),
        color: form.color || null,
        organic: form.organic,
        notes: orNull(form.notes),
        yieldThreshold: form.category === 'GRAPES' ? null : orNull(form.yieldThreshold),
      };
      return editing && editing !== 'new'
        ? api(`${base}/products/${editing}`, { method: 'PUT', body })
        : api(`${base}/products`, { method: 'POST', body });
    },
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) => api(`${base}/products/${id}/archive`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const set = (k: keyof ProductForm) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <section>
      <h2>Prodotti</h2>
      {data.products.length === 0 && (
        <p className="muted">Nessun prodotto: aggiungi uve, mosti e vini.</p>
      )}
      {data.products.map((p) => (
        <article key={p.id} className="card">
          <h3>
            {p.name} {p.archivedAt && <span className="badge">Archiviato</span>}
          </h3>
          <p>
            {categories.get(p.category) ?? p.category}
            {p.denomination && ` «${p.denomination}»`}
            {p.vintage !== null && ` · annata ${p.vintage}`}
            {p.color && ` · ${colors.get(p.color) ?? p.color}`}
            {p.organic && ' · biologico'}
            {p.yieldThreshold &&
              ` · soglia di resa ${p.yieldThreshold.replace(/\.00$/, '').replace('.', ',')} L/q`}
          </p>
          {p.varieties.length > 0 && <p className="muted">Vitigni: {p.varieties.join(', ')}</p>}
          {canManage && !p.archivedAt && (
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setForm(productForm(p));
                  setEditing(p.id);
                }}
              >
                Modifica
              </button>
              <button
                type="button"
                className="secondary"
                disabled={archive.isPending}
                onClick={() => archive.mutate(p.id)}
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
            setForm(emptyProduct);
            setEditing('new');
          }}
        >
          Aggiungi prodotto
        </button>
      )}
      {canManage && editing !== null && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            save.mutate();
          }}
        >
          <h3>{editing === 'new' ? 'Nuovo prodotto' : 'Modifica prodotto'}</h3>
          <label>
            Nome
            <input value={form.name} onChange={set('name')} required maxLength={120} />
          </label>
          <label>
            Categoria
            <select value={form.category} onChange={set('category')}>
              {data.catalog.categories.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {WITH_DENOMINATION.includes(form.category) && (
            <label>
              Denominazione
              <input
                value={form.denomination}
                onChange={set('denomination')}
                required
                maxLength={120}
              />
            </label>
          )}
          <label>
            Annata
            <input
              value={form.vintage}
              onChange={set('vintage')}
              inputMode="numeric"
              maxLength={4}
            />
          </label>
          <label>
            Vitigni (separati da virgola)
            <input value={form.varieties} onChange={set('varieties')} maxLength={600} />
          </label>
          <label>
            Colore
            <select value={form.color} onChange={set('color')}>
              <option value="">—</option>
              {data.catalog.colors.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={form.organic}
              onChange={() => setForm((f) => ({ ...f, organic: !f.organic }))}
            />
            Biologico
          </label>
          {form.category !== 'GRAPES' && (
            <label>
              Soglia di resa (litri per quintale di uve, facoltativa)
              <input
                value={form.yieldThreshold}
                onChange={set('yieldThreshold')}
                inputMode="decimal"
                maxLength={6}
              />
            </label>
          )}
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

// --- opening stock ---------------------------------------------------------------------------------

function StockLine({ s, label }: { s: OpeningStock; label: string }) {
  return (
    <>
      {label}: {litersText(s.liters)} di {s.productName} al {italianDate(s.onDate)}
      {s.viaDelegation && <span className="muted"> · tramite delega</span>}
      {s.notes && <div className="muted">{s.notes}</div>}
    </>
  );
}

function OpeningTab({ winery, data }: { winery: Winery; data: WineryOverview }) {
  const { base, canManage } = useWineryScope();
  const { api } = useSession();
  const refresh = useWineryRefresh();
  const [open, setOpen] = useState(false);
  const [vesselId, setVesselId] = useState('');
  const [productId, setProductId] = useState('');
  const [liters, setLiters] = useState('');
  const [onDate, setOnDate] = useState(winery.registerStartOn ?? '');
  const [notes, setNotes] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const free = winery.vessels.filter((v) => !v.retiredAt && !v.opening);
  const products = data.products.filter((p) => !p.archivedAt && p.category !== 'GRAPES');
  const live = [
    ...winery.vessels
      .filter((v) => v.opening)
      .map((v) => ({ s: v.opening as OpeningStock, label: `Vaso ${v.code}` })),
    ...winery.packaged.map((s) => ({ s, label: 'Confezionato' })),
  ];
  const record = useMutation({
    mutationFn: () =>
      api<{ id: string; warnings: string[] }>(`${base}/wineries/${winery.id}/opening-stocks`, {
        method: 'POST',
        body: {
          vesselId: vesselId || null,
          productId,
          liters,
          onDate,
          notes: orNull(notes),
        },
      }),
    onSuccess: async (res) => {
      setWarnings(res.warnings);
      setOpen(false);
      setLiters('');
      setNotes('');
      await refresh();
    },
  });
  const voidIt = useMutation({
    mutationFn: (id: string) =>
      api(`${base}/opening-stocks/${id}/void`, { method: 'POST', body: { reason } }),
    onSuccess: async () => {
      setVoiding(null);
      setReason('');
      await refresh();
    },
  });

  return (
    <section>
      <h2>Giacenza iniziale – {winery.name}</h2>
      <p className="muted">
        La giacenza da cui parte il registro, una sola volta per vaso (o per prodotto confezionato).
        Non si modifica: se è sbagliata si annulla con il motivo e si scrive di nuovo.
      </p>
      {live.length === 0 && <p className="muted">Nessuna giacenza iniziale registrata.</p>}
      {live.length > 0 && (
        <ul className="list">
          {live.map(({ s, label }) => (
            <li key={s.id}>
              <StockLine s={s} label={label} />
              {canManage && voiding !== s.id && (
                <div className="actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setVoiding(s.id);
                      setReason('');
                    }}
                  >
                    Annulla la giacenza
                  </button>
                </div>
              )}
              {voiding === s.id && (
                <form
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    voidIt.mutate(s.id);
                  }}
                >
                  <label>
                    Motivo dell’annullamento
                    <input
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      required
                      maxLength={500}
                    />
                  </label>
                  {voidIt.isError && <Problem error={voidIt.error} />}
                  <div className="actions">
                    <button type="submit" disabled={voidIt.isPending}>
                      Annulla la giacenza
                    </button>
                    <button type="button" className="secondary" onClick={() => setVoiding(null)}>
                      Lascia
                    </button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      <Warnings items={warnings} />
      {canManage && !open && (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setWarnings([]);
            setOnDate(winery.registerStartOn ?? '');
          }}
        >
          Registra una giacenza iniziale
        </button>
      )}
      {canManage && open && (
        <form
          onSubmit={(ev) => {
            ev.preventDefault();
            record.mutate();
          }}
        >
          <label>
            Vaso
            <select value={vesselId} onChange={(e) => setVesselId(e.target.value)}>
              <option value="">Confezionato (non in un vaso)</option>
              {free.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.code} ({litersText(v.capacityLiters)})
                </option>
              ))}
            </select>
          </label>
          <label>
            Prodotto
            <select value={productId} onChange={(e) => setProductId(e.target.value)} required>
              <option value="">Scegli…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Litri
            <input
              value={liters}
              onChange={(e) => setLiters(e.target.value)}
              required
              inputMode="decimal"
              maxLength={14}
            />
          </label>
          <label>
            Alla data
            <input
              type="date"
              value={onDate}
              onChange={(e) => setOnDate(e.target.value)}
              required
            />
          </label>
          <label>
            Note
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
          </label>
          {record.isError && <Problem error={record.error} />}
          <div className="actions">
            <button type="submit" disabled={record.isPending}>
              Registra
            </button>
            <button type="button" className="secondary" onClick={() => setOpen(false)}>
              Annulla
            </button>
          </div>
        </form>
      )}
      {winery.voided.length > 0 && (
        <details>
          <summary>Giacenze annullate ({winery.voided.length})</summary>
          <ul className="list">
            {winery.voided.map((s) => (
              <li key={s.id}>
                <StockLine s={s} label="Annullata" />
                <div className="muted">Motivo: {s.voidReason}</div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

// --- through a delegation --------------------------------------------------------------------------

export function DelegatedWineryPage({ me }: { me: Me }) {
  const { grantId = '' } = useParams();
  const { api } = useSession();
  const grants = useQuery({
    queryKey: ['grants', 'received'],
    queryFn: () => api<ReceivedGrant[]>('/grants/received'),
  });
  const grant = grants.data?.find((g) => g.id === grantId);
  if (grants.isError) return <Problem error={grants.error} />;
  if (!grants.data) return <p className="muted">Carico la delega…</p>;
  if (!grant?.winery) {
    return (
      <>
        <p>
          <Link to="/deleghe">← Deleghe</Link>
        </p>
        <p className="muted">Questa delega non comprende la cantina.</p>
      </>
    );
  }
  const scope: WineryScope = {
    base: `/grants/${grantId}/winery`,
    canManage: grant.operations.includes('UPDATE'),
    canExport: grant.operations.includes('EXPORT'),
    delegatedFor: grant.grantor.name,
    archive: grant.documents ? `/grants/${grantId}/documents` : null,
    docLink: (id) =>
      grant.documents ? `/deleghe/${grantId}/archivio/${id}` : `/deleghe/${grantId}/cantina`,
  };
  return (
    <WineryScopeContext.Provider value={scope}>
      <WineryPage me={me} />
    </WineryScopeContext.Provider>
  );
}
