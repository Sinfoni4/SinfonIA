import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';

import {
  dayText,
  EVENT_LABELS,
  LOT_DATE_KIND_LABELS,
  LOT_STATE_LABELS,
  LOT_UNIT_LABELS,
  qtyText,
  type FoodLot,
  type FoodLotDateKind,
  type FoodLotDetail,
  type FoodLotPartners,
  type FoodLotUnit,
  type FoodSupplierTrace,
  type FoodTraceNode,
} from '../api/foodLots';
import {
  dateTimeText,
  describeFoodSafetyError,
  readingText,
  type FoodEstablishment,
  type FoodLotState,
} from '../api/foodSafety';
import { useSession } from '../session/session';

import { useFoodScope } from './food-safety-scope';

import type { ArchiveDocument } from '../api/documents';
import type { FoodRecallStart } from '../api/foodRecalls';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7C-3a (AGR-07): the lots of a plant. Who manages HACCP writes a lot, what went into it (a
 * supplier, or another lot of the company) and where it went (a customer, or the direct sale); a
 * wrong row is voided with its reason and stays. The traceability goes one step back and one step
 * forward (Reg. CE 178/2002, art. 18), also from a lot of a supplier. The checks never block.
 */

const orNull = (v: string) => v.trim() || null;
const romeToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const UNITS = Object.entries(LOT_UNIT_LABELS) as Array<[FoodLotUnit, string]>;

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeFoodSafetyError(error)}
    </p>
  );
}

function useLotsRefresh() {
  const qc = useQueryClient();
  const { base } = useFoodScope();
  return () => qc.invalidateQueries({ queryKey: ['food-safety', base] });
}

const partner = (name: string | null, vat: string | null) =>
  `${name ?? '—'}${vat ? ` (P.IVA/CF ${vat})` : ''}`;

// --- shared pieces ---------------------------------------------------------------------------------

/** The lots of a plant a reading can be recorded on (not closed). */
export function LotPicker({
  base,
  establishmentId,
  value,
  onChange,
  id,
  optional = false,
}: {
  base: string;
  establishmentId: string;
  value: string;
  onChange: (id: string) => void;
  id: string;
  /** For a non-conformity opened by hand: the lot is not required. */
  optional?: boolean;
}) {
  const { api } = useSession();
  const lots = useQuery({
    queryKey: ['food-safety', base, 'lots', establishmentId, 'open'],
    queryFn: () => api<FoodLot[]>(`${base}/lots?${new URLSearchParams({ establishmentId })}`),
    select: (all) => all.filter((l) => l.state !== 'CLOSED'),
    retry: false,
  });
  return (
    <label htmlFor={id}>
      Lotto{optional ? ' (facoltativo)' : ''}
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} required={!optional}>
        <option value="">{optional ? '— nessuno —' : '—'}</option>
        {(lots.data ?? []).map((l) => (
          <option key={l.id} value={l.id}>
            {l.code} · {l.product}
            {l.state === 'BLOCKED' ? ' (bloccato)' : ''}
          </option>
        ))}
      </select>
      {lots.data?.length === 0 && <small> Nessun lotto aperto: crealo nella scheda Lotti.</small>}
    </label>
  );
}

/** After a non-conformity on an active lot: block it? Never done by itself. */
export function BlockLotPrompt({
  lot,
  onDone,
}: {
  lot: { id: string; code: string };
  onDone: () => void;
}) {
  const { base } = useFoodScope();
  const { api } = useSession();
  const refresh = useLotsRefresh();
  const [reason, setReason] = useState('');
  const block = useMutation({
    mutationFn: () => api(`${base}/lots/${lot.id}/block`, { method: 'POST', body: { reason } }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  return (
    <div className="notice" role="note" aria-label={`Bloccare il lotto ${lot.code}?`}>
      <p>
        La non conformità riguarda il lotto <strong>{lot.code}</strong>, ancora attivo. Vuoi
        bloccarlo finché non è valutata? Un lotto bloccato non può uscire.
      </p>
      <div className="actions">
        <label>
          Motivo
          <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
        </label>
        <button
          type="button"
          disabled={reason.trim().length < 2 || block.isPending}
          onClick={() => block.mutate()}
        >
          Blocca il lotto
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Non ora
        </button>
      </div>
      {block.isError && <Problem error={block.error} />}
    </div>
  );
}

// --- traceability ----------------------------------------------------------------------------------

/** «450 L»: every level of the chain with the unit of its own lot. */
const amount = (q: string, unit: FoodLotUnit) => `${qtyText(q)} ${LOT_UNIT_LABELS[unit]}`;

export function TraceTree({ node }: { node: FoodTraceNode }) {
  const unit = node.lot.unit;
  return (
    <div className="trace">
      <p>
        <strong>
          {node.lot.code} · {node.lot.product}
        </strong>{' '}
        <small>
          prodotto il {dayText(node.lot.producedOn)} · {LOT_STATE_LABELS[node.lot.state]}
        </small>
      </p>
      {node.from.length > 0 && (
        <>
          <h5>Da dove viene</h5>
          <ul>
            {node.from.map((f, i) =>
              f.kind === 'SUPPLIER' ? (
                <li key={i}>
                  {partner(f.supplierName, f.supplierVat)}
                  {f.supplierLot ? ` · lotto fornitore ${f.supplierLot}` : ''} · ricevuto il{' '}
                  {dayText(f.receivedOn)}
                  {f.quantity
                    ? ` · ${qtyText(f.quantity)}${f.unit ? ` ${LOT_UNIT_LABELS[f.unit]}` : ''}`
                    : ''}
                </li>
              ) : (
                <li key={i}>
                  Lotto interno{f.quantity ? `, ${amount(f.quantity, f.node.lot.unit)}` : ''}:
                  <TraceTree node={f.node} />
                </li>
              ),
            )}
          </ul>
        </>
      )}
      {node.to.length > 0 && (
        <>
          <h5>Dove è andato</h5>
          <ul>
            {node.to.map((t, i) =>
              t.kind === 'LOT' ? (
                <li key={i}>
                  Entrato nel lotto{t.quantity ? `, ${amount(t.quantity, unit)}` : ''}:
                  <TraceTree node={t.node} />
                </li>
              ) : (
                <li key={i}>
                  {t.kind === 'DIRECT_SALE'
                    ? 'Vendita diretta'
                    : partner(t.customerName, t.customerVat)}{' '}
                  · il {dayText(t.shippedOn)} · {amount(t.quantity, unit)}
                </li>
              ),
            )}
          </ul>
        </>
      )}
      {node.truncated && <p className="muted">La catena continua oltre: apri il lotto.</p>}
    </div>
  );
}

function LotTrace({ lotId }: { lotId: string }) {
  const { base } = useFoodScope();
  const { api } = useSession();
  const trace = useQuery({
    queryKey: ['food-safety', base, 'lot-trace', lotId],
    queryFn: () => api<FoodTraceNode>(`${base}/lots/${lotId}/trace`),
    retry: false,
  });
  if (trace.isError) return <Problem error={trace.error} />;
  if (!trace.data) return <p className="muted">Caricamento…</p>;
  return <TraceTree node={trace.data} />;
}

function SupplierLotSearch({ onRecall }: { onRecall?: (start: FoodRecallStart) => void }) {
  const { base, canManage } = useFoodScope();
  const { api } = useSession();
  const [supplierLot, setSupplierLot] = useState('');
  const [supplierVat, setSupplierVat] = useState('');
  const search = useMutation({
    mutationFn: () =>
      api<FoodSupplierTrace>(
        `${base}/lots/supplier-trace?${new URLSearchParams({
          supplierLot: supplierLot.trim(),
          ...(supplierVat.trim() ? { supplierVat: supplierVat.trim() } : {}),
        })}`,
      ),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        search.mutate();
      }}
      aria-label="Cerca un lotto del fornitore"
    >
      <h3>Da un lotto del fornitore</h3>
      <p className="muted">
        Se un fornitore segnala un suo lotto: in quali nostri lotti è entrato e dove sono andati.
      </p>
      <div className="actions">
        <label>
          Lotto del fornitore
          <input
            value={supplierLot}
            onChange={(e) => setSupplierLot(e.target.value)}
            required
            maxLength={60}
          />
        </label>
        <label>
          P.IVA o CF del fornitore (facoltativa)
          <input
            value={supplierVat}
            onChange={(e) => setSupplierVat(e.target.value)}
            maxLength={20}
          />
        </label>
        <button type="submit" disabled={search.isPending}>
          Cerca
        </button>
      </div>
      {search.isError && <Problem error={search.error} />}
      {search.data && search.data.matches.length === 0 && (
        <p className="muted">Nessun ingresso con il lotto «{search.data.supplierLot}».</p>
      )}
      {search.data?.matches.map((m, i) => (
        <article key={i} className="card">
          <p>
            {partner(m.supplierName, m.supplierVat)} · lotto {m.supplierLot} · ricevuto il{' '}
            {dayText(m.receivedOn)}
          </p>
          <TraceTree node={m.node} />
        </article>
      ))}
      {canManage && onRecall && search.data && search.data.matches.length > 0 && (
        <button
          type="button"
          onClick={() =>
            onRecall({
              lotIds: [...new Set(search.data.matches.map((m) => m.node.lot.id))],
              supplierLot: search.data.supplierLot,
              supplierVat: supplierVat.trim() || null,
            })
          }
        >
          Apri un ritiro o richiamo da questo lotto
        </button>
      )}
    </form>
  );
}

// --- the tab ---------------------------------------------------------------------------------------

type LotForm = {
  code: string;
  product: string;
  producedOn: string;
  quantity: string;
  unit: FoodLotUnit;
  bestBefore: string;
  bestBeforeKind: '' | FoodLotDateKind;
  notes: string;
};
const emptyLot = (): LotForm => ({
  code: '',
  product: '',
  producedOn: romeToday(),
  quantity: '',
  unit: 'KG',
  bestBefore: '',
  bestBeforeKind: '',
  notes: '',
});
const lotBody = (f: LotForm) => ({
  code: f.code.trim(),
  product: f.product.trim(),
  producedOn: f.producedOn,
  quantity: f.quantity.trim(),
  unit: f.unit,
  bestBefore: f.bestBefore || null,
  bestBeforeKind: f.bestBefore ? f.bestBeforeKind || null : null,
  notes: orNull(f.notes),
});

function LotFields({ form, setForm }: { form: LotForm; setForm: (f: LotForm) => void }) {
  const set = (k: keyof LotForm) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });
  return (
    <>
      <div className="actions">
        <label>
          Codice lotto
          <input value={form.code} onChange={set('code')} required maxLength={60} />
        </label>
        <label>
          Prodotto
          <input value={form.product} onChange={set('product')} required maxLength={200} />
        </label>
        <label>
          Prodotto il
          <input
            type="date"
            value={form.producedOn}
            max={romeToday()}
            onChange={set('producedOn')}
            required
          />
        </label>
      </div>
      <div className="actions">
        <label>
          Quantità
          <input
            value={form.quantity}
            onChange={set('quantity')}
            inputMode="decimal"
            required
            maxLength={14}
          />
        </label>
        <label>
          Unità
          <select value={form.unit} onChange={set('unit')}>
            {UNITS.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Data in etichetta
          <input
            type="date"
            value={form.bestBefore}
            min={form.producedOn}
            onChange={set('bestBefore')}
          />
        </label>
        <label>
          Tipo di data
          <select
            value={form.bestBeforeKind}
            onChange={set('bestBeforeKind')}
            required={Boolean(form.bestBefore)}
            disabled={!form.bestBefore}
          >
            <option value="">—</option>
            <option value="EXPIRY">Da consumarsi entro (scadenza)</option>
            <option value="TMC">Da consumarsi preferibilmente entro (TMC)</option>
          </select>
        </label>
      </div>
      <label>
        Note
        <input value={form.notes} onChange={set('notes')} maxLength={2000} />
      </label>
    </>
  );
}

export function LotsTab({
  est,
  seesAll,
  archive,
  onRecall,
}: {
  est: FoodEstablishment;
  seesAll: boolean;
  archive: ArchiveDocument[] | null;
  /** Fase 7C-3b-1: opens a withdrawal or recall from these lots (who sees the whole HACCP). */
  onRecall?: (start: FoodRecallStart) => void;
}) {
  const { base, canManage } = useFoodScope();
  const { api } = useSession();
  const refresh = useLotsRefresh();
  const [state, setState] = useState<'' | FoodLotState>('');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<LotForm>(emptyLot);
  const [openId, setOpenId] = useState<string | null>(null);
  const lots = useQuery({
    queryKey: ['food-safety', base, 'lots', est.id, state, q],
    queryFn: () =>
      api<FoodLot[]>(
        `${base}/lots?${new URLSearchParams({
          establishmentId: est.id,
          ...(state ? { state } : {}),
          ...(q.trim() ? { q: q.trim() } : {}),
        })}`,
      ),
    retry: false,
  });
  const create = useMutation({
    mutationFn: () =>
      api<{ id: string }>(`${base}/lots`, {
        method: 'POST',
        body: { establishmentId: est.id, ...lotBody(form) },
      }),
    onSuccess: async (r) => {
      setCreating(false);
      setForm(emptyLot());
      await refresh();
      setOpenId(r.id);
    },
  });

  if (openId) {
    return (
      <LotDetailView
        id={openId}
        archive={archive}
        onBack={() => setOpenId(null)}
        onRecall={seesAll ? onRecall : undefined}
      />
    );
  }

  return (
    <section>
      <h2>Lotti – {est.name}</h2>
      <p className="muted">
        Per ogni lotto: cosa è entrato (fornitore o altro lotto) e dove è uscito (cliente o vendita
        diretta). La tracciabilità va un passo indietro e un passo avanti (Reg. CE 178/2002, art.
        18). SinfonIA segnala le incongruenze ma non blocca nulla da sola e non avvisa clienti o
        autorità.
        {!seesAll && ' Vedi l’elenco dei lotti per registrare le rilevazioni.'}
      </p>
      <div className="actions">
        <label>
          Stato
          <select value={state} onChange={(e) => setState(e.target.value as '' | FoodLotState)}>
            <option value="">Tutti</option>
            {(Object.entries(LOT_STATE_LABELS) as Array<[FoodLotState, string]>).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Cerca (codice o prodotto)
          <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={60} />
        </label>
        {canManage && !creating && (
          <button type="button" className="secondary" onClick={() => setCreating(true)}>
            Nuovo lotto
          </button>
        )}
      </div>
      {creating && (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            create.mutate();
          }}
          aria-label="Nuovo lotto"
        >
          <h3>Nuovo lotto</h3>
          <LotFields form={form} setForm={setForm} />
          <div className="actions">
            <button type="submit" disabled={create.isPending}>
              Crea il lotto
            </button>
            <button type="button" className="secondary" onClick={() => setCreating(false)}>
              Annulla
            </button>
          </div>
          {create.isError && <Problem error={create.error} />}
        </form>
      )}
      {lots.isError && <Problem error={lots.error} />}
      {lots.data && lots.data.length === 0 && <p className="muted">Nessun lotto.</p>}
      {lots.data && lots.data.length > 0 && (
        <table className="list">
          <caption className="visually-hidden">Lotti</caption>
          <thead>
            <tr>
              <th>Codice</th>
              <th>Prodotto</th>
              <th>Prodotto il</th>
              <th>Quantità</th>
              <th>Data in etichetta</th>
              <th>Stato</th>
              {seesAll && <th>Avvisi</th>}
              {seesAll && <th />}
            </tr>
          </thead>
          <tbody>
            {lots.data.map((l) => (
              <tr key={l.id} className={l.state === 'CLOSED' ? 'muted' : undefined}>
                <td>{l.code}</td>
                <td>{l.product}</td>
                <td>{dayText(l.producedOn)}</td>
                <td>
                  {qtyText(l.quantity)} {LOT_UNIT_LABELS[l.unit]}
                  {l.left !== null && (
                    <>
                      <br />
                      <small>
                        restano {qtyText(l.left)} {LOT_UNIT_LABELS[l.unit]}
                      </small>
                    </>
                  )}
                </td>
                <td>
                  {l.bestBefore && l.bestBeforeKind
                    ? `${LOT_DATE_KIND_LABELS[l.bestBeforeKind]} ${dayText(l.bestBefore)}`
                    : '—'}
                </td>
                <td>
                  {l.state === 'BLOCKED' ? (
                    <strong>{LOT_STATE_LABELS[l.state]}</strong>
                  ) : (
                    LOT_STATE_LABELS[l.state]
                  )}
                </td>
                {seesAll && (
                  <td>
                    {l.warnings.length === 0
                      ? '—'
                      : l.warnings.map((w) => (
                          <small key={w} className="error">
                            {w}
                            <br />
                          </small>
                        ))}
                  </td>
                )}
                {seesAll && (
                  <td>
                    <button type="button" className="secondary" onClick={() => setOpenId(l.id)}>
                      Apri
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {seesAll && <SupplierLotSearch onRecall={onRecall} />}
    </section>
  );
}

// --- one lot ---------------------------------------------------------------------------------------

type InForm = {
  kind: 'SUPPLIER' | 'LOT';
  supplierName: string;
  supplierVat: string;
  supplierLot: string;
  sourceLotId: string;
  receivedOn: string;
  quantity: string;
  unit: '' | FoodLotUnit;
  documentId: string;
  notes: string;
};
const emptyIn = (): InForm => ({
  kind: 'SUPPLIER',
  supplierName: '',
  supplierVat: '',
  supplierLot: '',
  sourceLotId: '',
  receivedOn: romeToday(),
  quantity: '',
  unit: '',
  documentId: '',
  notes: '',
});
type OutForm = {
  kind: 'CUSTOMER' | 'DIRECT_SALE';
  customerName: string;
  customerVat: string;
  shippedOn: string;
  quantity: string;
  documentId: string;
  notes: string;
};
const emptyOut = (): OutForm => ({
  kind: 'CUSTOMER',
  customerName: '',
  customerVat: '',
  shippedOn: romeToday(),
  quantity: '',
  documentId: '',
  notes: '',
});

function DocPicker({
  archive,
  value,
  onChange,
}: {
  archive: ArchiveDocument[] | null;
  value: string;
  onChange: (v: string) => void;
}) {
  if (archive === null) return null;
  return (
    <label>
      Documento (dall’archivio, facoltativo)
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

function LotDetailView({
  id,
  archive,
  onBack,
  onRecall,
}: {
  id: string;
  archive: ArchiveDocument[] | null;
  onBack: () => void;
  onRecall?: (start: FoodRecallStart) => void;
}) {
  const { base, canManage } = useFoodScope();
  const { api } = useSession();
  const refresh = useLotsRefresh();
  const [acting, setActing] = useState<'block' | 'release' | 'close' | 'edit' | null>(null);
  const [reason, setReason] = useState('');
  const [edit, setEdit] = useState<LotForm>(emptyLot);
  const [adding, setAdding] = useState<'in' | 'out' | null>(null);
  const [inForm, setInForm] = useState<InForm>(emptyIn);
  const [outForm, setOutForm] = useState<OutForm>(emptyOut);
  const [voiding, setVoiding] = useState<{ kind: 'input' | 'output'; id: string } | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [showTrace, setShowTrace] = useState(false);
  const lot = useQuery({
    queryKey: ['food-safety', base, 'lot', id],
    queryFn: () => api<FoodLotDetail>(`${base}/lots/${id}`),
    retry: false,
  });
  const partners = useQuery({
    queryKey: ['food-safety', base, 'lot-partners'],
    queryFn: () => api<FoodLotPartners>(`${base}/lots/partners`),
    enabled: canManage,
    retry: false,
  });
  const others = useQuery({
    queryKey: ['food-safety', base, 'lots', 'all'],
    queryFn: () => api<FoodLot[]>(`${base}/lots`),
    enabled: canManage && adding === 'in',
    select: (all) => all.filter((l) => l.id !== id),
    retry: false,
  });
  const done = async () => {
    setActing(null);
    setReason('');
    setVoiding(null);
    await refresh();
  };
  const move = useMutation({
    mutationFn: (m: 'block' | 'release' | 'close') =>
      api(`${base}/lots/${id}/${m}`, { method: 'POST', body: { reason } }),
    onSuccess: done,
  });
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/lots/${id}`, { method: 'PUT', body: { ...lotBody(edit), reason } }),
    onSuccess: done,
  });
  const addIn = useMutation({
    mutationFn: () =>
      api<{ id: string; warnings: string[] }>(`${base}/lots/${id}/inputs`, {
        method: 'POST',
        body:
          inForm.kind === 'LOT'
            ? {
                kind: 'LOT',
                sourceLotId: inForm.sourceLotId,
                receivedOn: inForm.receivedOn,
                quantity: inForm.quantity.trim(),
                documentId: inForm.documentId || null,
                notes: orNull(inForm.notes),
              }
            : {
                kind: 'SUPPLIER',
                supplierName: inForm.supplierName.trim(),
                supplierVat: orNull(inForm.supplierVat),
                supplierLot: orNull(inForm.supplierLot),
                receivedOn: inForm.receivedOn,
                quantity: orNull(inForm.quantity),
                unit: inForm.quantity.trim() ? inForm.unit || null : null,
                documentId: inForm.documentId || null,
                notes: orNull(inForm.notes),
              },
      }),
    onSuccess: async (r) => {
      setAdding(null);
      setInForm(emptyIn());
      setWarnings(r.warnings);
      await refresh();
    },
  });
  const addOut = useMutation({
    mutationFn: () =>
      api<{ id: string; warnings: string[] }>(`${base}/lots/${id}/outputs`, {
        method: 'POST',
        body: {
          kind: outForm.kind,
          ...(outForm.kind === 'CUSTOMER'
            ? {
                customerName: outForm.customerName.trim(),
                customerVat: orNull(outForm.customerVat),
              }
            : {}),
          shippedOn: outForm.shippedOn,
          quantity: outForm.quantity.trim(),
          documentId: outForm.documentId || null,
          notes: orNull(outForm.notes),
        },
      }),
    onSuccess: async (r) => {
      setAdding(null);
      setOutForm(emptyOut());
      setWarnings(r.warnings);
      await refresh();
    },
  });
  const voidOne = useMutation({
    mutationFn: (v: { kind: 'input' | 'output'; id: string }) =>
      api(`${base}/lot-${v.kind}s/${v.id}/void`, { method: 'POST', body: { reason } }),
    onSuccess: done,
  });

  const back = (
    <button type="button" className="secondary" onClick={onBack}>
      ← Tutti i lotti
    </button>
  );
  if (lot.isError) {
    return (
      <section>
        {back}
        <Problem error={lot.error} />
      </section>
    );
  }
  if (!lot.data) return <p className="muted">Caricamento…</p>;
  const l = lot.data;
  const unit = LOT_UNIT_LABELS[l.unit];
  const open = l.state !== 'CLOSED';
  const reasonBox = (label: string, action: () => void, pending: boolean) => (
    <div className="actions confirm">
      <label>
        Motivo
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
      </label>
      <button type="button" disabled={reason.trim().length < 2 || pending} onClick={action}>
        {label}
      </button>
      <button type="button" className="secondary" onClick={() => setActing(null)}>
        Lascia
      </button>
    </div>
  );

  return (
    <section aria-label={`Lotto ${l.code}`}>
      {back}
      <h2>
        Lotto {l.code} · {l.product}
      </h2>
      <p>
        {l.establishment.name} · prodotto il {dayText(l.producedOn)} · {qtyText(l.quantity)} {unit}
        {l.bestBefore && l.bestBeforeKind
          ? ` · ${LOT_DATE_KIND_LABELS[l.bestBeforeKind]} ${dayText(l.bestBefore)}`
          : ''}{' '}
        · <strong>{LOT_STATE_LABELS[l.state]}</strong>
      </p>
      {l.notes && <p className="muted">{l.notes}</p>}
      <p className="muted">
        Uscito: {qtyText(l.shipped)} {unit} · usato in altri lotti: {qtyText(l.usedInLots)} {unit} ·
        restano {qtyText(l.left ?? '0')} {unit}
      </p>
      {[...new Set([...l.warnings, ...warnings])].map((w) => (
        <p key={w} className="error" role="note">
          {w}
        </p>
      ))}

      {canManage && open && acting === null && (
        <div className="actions">
          {l.state === 'ACTIVE' && (
            <button type="button" onClick={() => setActing('block')}>
              Blocca
            </button>
          )}
          {l.state === 'BLOCKED' && (
            <button type="button" onClick={() => setActing('release')}>
              Sblocca
            </button>
          )}
          <button type="button" className="secondary" onClick={() => setActing('close')}>
            Chiudi il lotto
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setEdit({
                code: l.code,
                product: l.product,
                producedOn: l.producedOn,
                quantity: l.quantity,
                unit: l.unit,
                bestBefore: l.bestBefore ?? '',
                bestBeforeKind: l.bestBeforeKind ?? '',
                notes: l.notes ?? '',
              });
              setReason('');
              setActing('edit');
            }}
          >
            Correggi i dati
          </button>
        </div>
      )}
      {acting === 'block' &&
        reasonBox('Conferma il blocco', () => move.mutate('block'), move.isPending)}
      {acting === 'release' &&
        reasonBox('Conferma lo sblocco', () => move.mutate('release'), move.isPending)}
      {acting === 'close' &&
        reasonBox('Conferma la chiusura', () => move.mutate('close'), move.isPending)}
      {move.isError && <Problem error={move.error} />}
      {acting === 'edit' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
          aria-label="Correggi il lotto"
        >
          <LotFields form={edit} setForm={setEdit} />
          {reasonBox('Salva la correzione', () => save.mutate(), save.isPending)}
          {save.isError && <Problem error={save.error} />}
        </form>
      )}

      <h3>Cosa è entrato</h3>
      {l.inputs.length === 0 && <p className="muted">Nessun ingresso registrato.</p>}
      <ul>
        {l.inputs.map((r) => (
          <li key={r.id} className={r.voided ? 'muted' : undefined}>
            {r.kind === 'LOT' && r.sourceLot
              ? `Lotto interno ${r.sourceLot.code} · ${r.sourceLot.product}`
              : `${partner(r.supplierName, r.supplierVat)}${r.supplierLot ? ` · lotto fornitore ${r.supplierLot}` : ''}`}{' '}
            · il {dayText(r.receivedOn)}
            {r.quantity
              ? ` · ${qtyText(r.quantity)}${r.unit ? ` ${LOT_UNIT_LABELS[r.unit]}` : ''}`
              : ''}
            {r.document ? ` · documento: ${r.document.title}` : ''}
            {r.notes ? ` · ${r.notes}` : ''}
            <small>
              {' '}
              ({r.viaDelegation ? 'tramite delega' : (r.by ?? '—')})
              {r.voided &&
                ` · annullato il ${dateTimeText(r.voided.at)}${r.voided.reason ? `: ${r.voided.reason}` : ''}`}
            </small>{' '}
            {canManage && !r.voided && voiding?.id !== r.id && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setReason('');
                  setVoiding({ kind: 'input', id: r.id });
                }}
              >
                Annulla
              </button>
            )}
            {voiding?.id === r.id &&
              reasonBox(
                'Conferma l’annullamento',
                () => voidOne.mutate(voiding),
                voidOne.isPending,
              )}
          </li>
        ))}
      </ul>
      {canManage && open && adding !== 'in' && (
        <button type="button" className="secondary" onClick={() => setAdding('in')}>
          Aggiungi un ingresso
        </button>
      )}
      {adding === 'in' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addIn.mutate();
          }}
          aria-label="Nuovo ingresso"
        >
          <div className="actions">
            <label>
              Da
              <select
                value={inForm.kind}
                onChange={(e) => setInForm({ ...inForm, kind: e.target.value as InForm['kind'] })}
              >
                <option value="SUPPLIER">Un fornitore</option>
                <option value="LOT">Un altro nostro lotto</option>
              </select>
            </label>
            {inForm.kind === 'SUPPLIER' ? (
              <>
                <label>
                  Fornitore
                  <input
                    list="lot-suppliers"
                    value={inForm.supplierName}
                    onChange={(e) => {
                      const found = partners.data?.suppliers.find((s) => s.name === e.target.value);
                      setInForm({
                        ...inForm,
                        supplierName: e.target.value,
                        supplierVat: found?.vat ?? inForm.supplierVat,
                      });
                    }}
                    required
                    maxLength={200}
                  />
                  <datalist id="lot-suppliers">
                    {(partners.data?.suppliers ?? []).map((s) => (
                      <option key={`${s.name}|${s.vat ?? ''}`} value={s.name} />
                    ))}
                  </datalist>
                </label>
                <label>
                  P.IVA o CF
                  <input
                    value={inForm.supplierVat}
                    onChange={(e) => setInForm({ ...inForm, supplierVat: e.target.value })}
                    maxLength={20}
                  />
                </label>
                <label>
                  Lotto del fornitore
                  <input
                    value={inForm.supplierLot}
                    onChange={(e) => setInForm({ ...inForm, supplierLot: e.target.value })}
                    maxLength={60}
                  />
                </label>
              </>
            ) : (
              <label>
                Lotto
                <select
                  value={inForm.sourceLotId}
                  onChange={(e) => setInForm({ ...inForm, sourceLotId: e.target.value })}
                  required
                >
                  <option value="">—</option>
                  {(others.data ?? []).map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.code} · {o.product}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="actions">
            <label>
              Data
              <input
                type="date"
                value={inForm.receivedOn}
                max={romeToday()}
                onChange={(e) => setInForm({ ...inForm, receivedOn: e.target.value })}
                required
              />
            </label>
            <label>
              Quantità{inForm.kind === 'SUPPLIER' ? ' (facoltativa)' : ''}
              <input
                value={inForm.quantity}
                onChange={(e) => setInForm({ ...inForm, quantity: e.target.value })}
                inputMode="decimal"
                required={inForm.kind === 'LOT'}
                maxLength={14}
              />
            </label>
            {inForm.kind === 'SUPPLIER' && (
              <label>
                Unità
                <select
                  value={inForm.unit}
                  onChange={(e) => setInForm({ ...inForm, unit: e.target.value as InForm['unit'] })}
                  required={Boolean(inForm.quantity.trim())}
                >
                  <option value="">—</option>
                  {UNITS.map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <DocPicker
              archive={archive}
              value={inForm.documentId}
              onChange={(v) => setInForm({ ...inForm, documentId: v })}
            />
          </div>
          <label>
            Note
            <input
              value={inForm.notes}
              onChange={(e) => setInForm({ ...inForm, notes: e.target.value })}
              maxLength={2000}
            />
          </label>
          <div className="actions">
            <button type="submit" disabled={addIn.isPending}>
              Registra l’ingresso
            </button>
            <button type="button" className="secondary" onClick={() => setAdding(null)}>
              Annulla
            </button>
          </div>
          {addIn.isError && <Problem error={addIn.error} />}
        </form>
      )}

      <h3>Dove è uscito</h3>
      {l.outputs.length === 0 && l.usedIn.length === 0 && (
        <p className="muted">Nessuna uscita registrata.</p>
      )}
      <ul>
        {l.outputs.map((r) => (
          <li key={r.id} className={r.voided ? 'muted' : undefined}>
            {r.kind === 'DIRECT_SALE' ? 'Vendita diretta' : partner(r.customerName, r.customerVat)}{' '}
            · il {dayText(r.shippedOn)} · {qtyText(r.quantity)} {unit}
            {r.document ? ` · documento: ${r.document.title}` : ''}
            {r.notes ? ` · ${r.notes}` : ''}
            <small>
              {' '}
              ({r.viaDelegation ? 'tramite delega' : (r.by ?? '—')})
              {r.voided &&
                ` · annullata il ${dateTimeText(r.voided.at)}${r.voided.reason ? `: ${r.voided.reason}` : ''}`}
            </small>{' '}
            {canManage && !r.voided && voiding?.id !== r.id && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setReason('');
                  setVoiding({ kind: 'output', id: r.id });
                }}
              >
                Annulla
              </button>
            )}
            {voiding?.id === r.id &&
              reasonBox(
                'Conferma l’annullamento',
                () => voidOne.mutate(voiding),
                voidOne.isPending,
              )}
          </li>
        ))}
        {l.usedIn.map((u) => (
          <li key={u.inputId}>
            Entrato nel lotto {u.lot.code} · {u.lot.product} · il {dayText(u.receivedOn)}
            {u.quantity ? ` · ${qtyText(u.quantity)} ${unit}` : ''}
          </li>
        ))}
      </ul>
      {voidOne.isError && <Problem error={voidOne.error} />}
      {canManage && l.state === 'ACTIVE' && adding !== 'out' && (
        <button type="button" className="secondary" onClick={() => setAdding('out')}>
          Aggiungi un’uscita
        </button>
      )}
      {adding === 'out' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addOut.mutate();
          }}
          aria-label="Nuova uscita"
        >
          <div className="actions">
            <label>
              A
              <select
                value={outForm.kind}
                onChange={(e) =>
                  setOutForm({ ...outForm, kind: e.target.value as OutForm['kind'] })
                }
              >
                <option value="CUSTOMER">Un cliente</option>
                <option value="DIRECT_SALE">Vendita diretta (in blocco)</option>
              </select>
            </label>
            {outForm.kind === 'CUSTOMER' && (
              <>
                <label>
                  Cliente
                  <input
                    list="lot-customers"
                    value={outForm.customerName}
                    onChange={(e) => {
                      const found = partners.data?.customers.find((c) => c.name === e.target.value);
                      setOutForm({
                        ...outForm,
                        customerName: e.target.value,
                        customerVat: found?.vat ?? outForm.customerVat,
                      });
                    }}
                    required
                    maxLength={200}
                  />
                  <datalist id="lot-customers">
                    {(partners.data?.customers ?? []).map((c) => (
                      <option key={`${c.name}|${c.vat ?? ''}`} value={c.name} />
                    ))}
                  </datalist>
                </label>
                <label>
                  P.IVA o CF
                  <input
                    value={outForm.customerVat}
                    onChange={(e) => setOutForm({ ...outForm, customerVat: e.target.value })}
                    maxLength={20}
                  />
                </label>
              </>
            )}
          </div>
          <div className="actions">
            <label>
              Data
              <input
                type="date"
                value={outForm.shippedOn}
                min={l.producedOn}
                max={romeToday()}
                onChange={(e) => setOutForm({ ...outForm, shippedOn: e.target.value })}
                required
              />
            </label>
            <label>
              Quantità ({unit})
              <input
                value={outForm.quantity}
                onChange={(e) => setOutForm({ ...outForm, quantity: e.target.value })}
                inputMode="decimal"
                required
                maxLength={14}
              />
            </label>
            <DocPicker
              archive={archive}
              value={outForm.documentId}
              onChange={(v) => setOutForm({ ...outForm, documentId: v })}
            />
          </div>
          <label>
            Note
            <input
              value={outForm.notes}
              onChange={(e) => setOutForm({ ...outForm, notes: e.target.value })}
              maxLength={2000}
            />
          </label>
          <div className="actions">
            <button type="submit" disabled={addOut.isPending}>
              Registra l’uscita
            </button>
            <button type="button" className="secondary" onClick={() => setAdding(null)}>
              Annulla
            </button>
          </div>
          {addOut.isError && <Problem error={addOut.error} />}
        </form>
      )}

      <h3>Tracciabilità</h3>
      {showTrace ? (
        <LotTrace lotId={l.id} />
      ) : (
        <button type="button" className="secondary" onClick={() => setShowTrace(true)}>
          Un passo indietro, un passo avanti
        </button>
      )}
      {canManage && onRecall && (
        <p>
          <button type="button" onClick={() => onRecall({ lotIds: [l.id] })}>
            Apri un ritiro o richiamo da questo lotto
          </button>
        </p>
      )}

      {l.readings.length > 0 && (
        <>
          <h3>Rilevazioni sul lotto</h3>
          <ul>
            {l.readings.map((r) => (
              <li key={r.id} className={r.voided ? 'muted' : undefined}>
                {dateTimeText(r.measuredAt)} · {r.point} · {readingText(r)}
                {r.voided ? ' (annullata)' : ''}
              </li>
            ))}
          </ul>
        </>
      )}
      {l.nonConformities.length > 0 && (
        <>
          <h3>Non conformità</h3>
          <ul>
            {l.nonConformities.map((n) => (
              <li key={n.id}>
                {n.number}/{n.year} · {n.state === 'CLOSED' ? 'chiusa' : 'aperta'}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Storia</h3>
      <ul>
        {l.events.map((e, i) => (
          <li key={i}>
            {dateTimeText(e.createdAt)} · {EVENT_LABELS[e.eventType] ?? e.eventType}
            {e.reason ? `: ${e.reason}` : ''}{' '}
            <small>({e.viaDelegation ? 'tramite delega' : (e.by ?? '—')})</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
