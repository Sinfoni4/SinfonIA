import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

import { ApiError } from '../api/client';
import { italianDate } from '../api/land';
import {
  describeWasteError,
  WASTE_MOVEMENT_LABELS,
  WASTE_UNIT_LABELS,
  type DocRef,
  type RegisterEntry,
  type StockLine,
  type WasteDelivery,
  type WasteForm,
  type WasteMovement,
  type WasteOverview,
  type WastePartner,
  type WasteType,
  type WasteUnit,
} from '../api/waste';
import { useSession } from '../session/session';

import { useWasteScope } from './waste-scope';

import type { ArchiveDocument } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7B-2 (AGR-09): what happens to the waste. The register is numbered by site and year and
 * never changed: a wrong line is voided with a reason. A FIR is written as the company has it
 * (SinfonIA neither issues nor stamps it) and checked against transporter and plant; its warnings
 * are read and accepted by a person. Only the types with a confirmed EER code can be written.
 */

const UNITS = Object.keys(WASTE_UNIT_LABELS) as WasteUnit[];
const today = () => new Date().toISOString().slice(0, 10);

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

/** The types of waste with a confirmed EER code: the only ones the register takes. */
function useConfirmedTypes() {
  const { base } = useWasteScope();
  const { api } = useSession();
  return useQuery({
    queryKey: ['waste', base, 'types'],
    queryFn: () => api<WasteType[]>(`${base}/types`),
    select: (types) => types.filter((t) => t.eerCode && t.confirmedAt && !t.archivedAt),
  });
}

function usePartners() {
  const { base } = useWasteScope();
  const { api } = useSession();
  return useQuery({
    queryKey: ['waste', base, 'partners'],
    queryFn: () => api<WastePartner[]>(`${base}/partners`),
    select: (ps) => ps.filter((p) => !p.archivedAt),
  });
}

function useRefresh() {
  const { base } = useWasteScope();
  const qc = useQueryClient();
  return () => {
    for (const key of ['register', 'stock', 'forms', 'deliveries', 'overview']) {
      void qc.invalidateQueries({ queryKey: ['waste', base, key] });
    }
  };
}

function typeLabel(t: WasteType) {
  return `${t.description} (${t.eerCode})`;
}

function SiteTypeFields({
  sites,
  types,
  siteId,
  typeId,
  onSite,
  onType,
}: {
  sites: WasteOverview['sites'];
  types: WasteType[];
  siteId: string;
  typeId: string;
  onSite: (v: string) => void;
  onType: (v: string) => void;
}) {
  const fit = types.filter((t) => !t.siteId || t.siteId === siteId);
  return (
    <>
      <label>
        Sede
        <select value={siteId} onChange={(e) => onSite(e.target.value)}>
          <option value="">—</option>
          {sites
            .filter((s) => !s.archivedAt)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </select>
      </label>
      <label>
        Tipologia (solo con codice EER confermato)
        <select value={typeId} onChange={(e) => onType(e.target.value)}>
          <option value="">—</option>
          {fit.map((t) => (
            <option key={t.id} value={t.id}>
              {typeLabel(t)}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

function QuantityFields({
  quantity,
  unit,
  onQuantity,
  onUnit,
  label = 'Quantità',
}: {
  quantity: string;
  unit: WasteUnit;
  onQuantity: (v: string) => void;
  onUnit: (v: WasteUnit) => void;
  label?: string;
}) {
  return (
    <>
      <label>
        {label}
        <input inputMode="decimal" value={quantity} onChange={(e) => onQuantity(e.target.value)} />
      </label>
      <label>
        Unità
        <select value={unit} onChange={(e) => onUnit(e.target.value as WasteUnit)}>
          {UNITS.map((u) => (
            <option key={u} value={u}>
              {WASTE_UNIT_LABELS[u]}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

function ReasonForm({
  label,
  onSubmit,
  pending,
  error,
  onCancel,
}: {
  label: string;
  onSubmit: (reason: string) => void;
  pending: boolean;
  error: unknown;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <form
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(reason);
      }}
    >
      <label>
        Motivo
        <input value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} />
      </label>
      {error ? <Problem error={error} /> : null}
      <div className="actions">
        <button type="submit" disabled={pending || reason.trim().length < 3}>
          {label}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>
          Lascia stare
        </button>
      </div>
    </form>
  );
}

// --- register -----------------------------------------------------------------------------------

export function RegisterTab({ data, canManage }: { data: WasteOverview; canManage: boolean }) {
  const { base } = useWasteScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const types = useConfirmedTypes();
  const [siteFilter, setSiteFilter] = useState('');
  const register = useQuery({
    queryKey: ['waste', base, 'register', siteFilter],
    queryFn: () =>
      api<RegisterEntry[]>(`${base}/register${siteFilter ? `?siteId=${siteFilter}` : ''}`),
  });
  const [draft, setDraft] = useState({
    siteId: '',
    typeId: '',
    movement: 'LOAD' as WasteMovement,
    operationOn: today(),
    quantity: '',
    unit: 'KG' as WasteUnit,
    destinationOp: '',
    notes: '',
  });
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) =>
    setDraft((d) => ({ ...d, [k]: v }));
  const add = useMutation({
    mutationFn: () =>
      api(`${base}/register`, {
        method: 'POST',
        body: {
          ...draft,
          destinationOp: draft.movement === 'UNLOAD' ? draft.destinationOp || null : null,
          notes: draft.notes || null,
        },
      }),
    onSuccess: () => {
      setDraft((d) => ({ ...d, quantity: '', notes: '', destinationOp: '' }));
      refresh();
    },
  });
  const [voiding, setVoiding] = useState<string | null>(null);
  const voidEntry = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api(`${base}/register/${id}/void`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      setVoiding(null);
      refresh();
    },
  });
  return (
    <section>
      <p className="muted">
        Registro cronologico di carico e scarico, numerato per sede e anno. Una riga non si modifica
        e non si cancella: se è sbagliata si annulla con il motivo. Gli scarichi dei FIR e dei
        conferimenti si scrivono da soli.
      </p>
      <label>
        Sede
        <select value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)}>
          <option value="">Tutte</option>
          {data.sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {register.isError && <Problem error={register.error} />}
      {register.data && register.data.length === 0 && (
        <p className="muted">Nessuna riga nel registro.</p>
      )}
      {register.data && register.data.length > 0 && (
        <table>
          <caption>Registro di carico e scarico</caption>
          <thead>
            <tr>
              <th scope="col">N.</th>
              <th scope="col">Data</th>
              <th scope="col">Sede</th>
              <th scope="col">Movimento</th>
              <th scope="col">Rifiuto</th>
              <th scope="col">Quantità</th>
              <th scope="col">Annotazioni</th>
              {canManage && <th scope="col">Azioni</th>}
            </tr>
          </thead>
          <tbody>
            {register.data.map((e) => (
              <tr key={e.id} className={e.voided ? 'muted' : undefined}>
                <td>
                  {e.number}/{e.year}
                </td>
                <td>{italianDate(e.operationOn)}</td>
                <td>{e.siteName}</td>
                <td>
                  {e.movementLabel}
                  {e.destinationOp ? ` (${e.destinationOp})` : ''}
                </td>
                <td>
                  {e.typeDescription} · {e.eerCode}
                </td>
                <td>
                  {e.quantity} {e.unitLabel}
                </td>
                <td>
                  {e.form ? `FIR n. ${e.form.number}` : e.notes}
                  {e.voided && (
                    <>
                      {' '}
                      <span className="badge warn">Annullata: {e.voided.reason}</span>
                    </>
                  )}
                </td>
                {canManage && (
                  <td>
                    {!e.voided && !e.form && !e.deliveryId && voiding !== e.id && (
                      <button type="button" className="link" onClick={() => setVoiding(e.id)}>
                        Annulla la riga {e.number}/{e.year}
                      </button>
                    )}
                    {voiding === e.id && (
                      <ReasonForm
                        label="Annulla la riga"
                        pending={voidEntry.isPending}
                        error={voidEntry.error}
                        onCancel={() => setVoiding(null)}
                        onSubmit={(reason) => voidEntry.mutate({ id: e.id, reason })}
                      />
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canManage && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate();
          }}
        >
          <h2>Nuova riga</h2>
          {types.data && types.data.length === 0 && (
            <p className="muted">
              Nessuna tipologia con il codice EER confermato: confermalo nella scheda «Tipologie di
              rifiuto».
            </p>
          )}
          <label>
            Movimento
            <select
              value={draft.movement}
              onChange={(e) => set('movement', e.target.value as WasteMovement)}
            >
              {(Object.keys(WASTE_MOVEMENT_LABELS) as WasteMovement[]).map((m) => (
                <option key={m} value={m}>
                  {WASTE_MOVEMENT_LABELS[m]}
                </option>
              ))}
            </select>
          </label>
          <SiteTypeFields
            sites={data.sites}
            types={types.data ?? []}
            siteId={draft.siteId}
            typeId={draft.typeId}
            onSite={(v) => set('siteId', v)}
            onType={(v) => set('typeId', v)}
          />
          <label>
            Data dell’operazione
            <input
              type="date"
              value={draft.operationOn}
              onChange={(e) => set('operationOn', e.target.value)}
            />
          </label>
          <QuantityFields
            quantity={draft.quantity}
            unit={draft.unit}
            onQuantity={(v) => set('quantity', v)}
            onUnit={(v) => set('unit', v)}
          />
          {draft.movement === 'UNLOAD' && (
            <label>
              Operazione di destino (R1…R13, D1…D15)
              <input
                value={draft.destinationOp}
                maxLength={5}
                onChange={(e) => set('destinationOp', e.target.value)}
              />
            </label>
          )}
          <label>
            Annotazioni{draft.movement === 'UNLOAD' ? ' (obbligatorie per uno scarico)' : ''}
            <textarea rows={2} value={draft.notes} onChange={(e) => set('notes', e.target.value)} />
          </label>
          {add.isError && <Problem error={add.error} />}
          <button type="submit" disabled={add.isPending || !draft.siteId || !draft.typeId}>
            Scrivi nel registro
          </button>
        </form>
      )}
    </section>
  );
}

// --- stock --------------------------------------------------------------------------------------

export function StockTab() {
  const { base } = useWasteScope();
  const { api } = useSession();
  const stock = useQuery({
    queryKey: ['waste', base, 'stock'],
    queryFn: () => api<StockLine[]>(`${base}/stock`),
  });
  return (
    <section>
      <p className="muted">
        Quanto c’è in deposito, dal registro: il rifiuto caricato per primo è il primo che esce. Per
        una sede con deposito «temporale» il rifiuto più vecchio va avviato a recupero o smaltimento
        entro 3 mesi; la data è anche nelle scadenze.
      </p>
      {stock.isError && <Problem error={stock.error} />}
      {stock.data && stock.data.length === 0 && <p className="muted">Niente in deposito.</p>}
      {stock.data && stock.data.length > 0 && (
        <ul className="cards">
          {stock.data.map((l) => (
            <li key={`${l.siteId}-${l.typeId}-${l.unit}`} className="card">
              <strong>{l.typeDescription}</strong> · {l.eerCode}
              {l.hazardous ? ' · pericoloso' : ''}
              <div className="muted">{l.siteName}</div>
              <div>
                In deposito: <strong>{l.balance}</strong> {l.unitLabel} (caricati {l.loaded},
                scaricati {l.unloaded})
              </div>
              {l.oldestOn && <div>Il più vecchio dal {italianDate(l.oldestOn)}</div>}
              {l.leaveBy && <div>Da avviare entro il {italianDate(l.leaveBy)}</div>}
              {l.warnings.length > 0 && (
                <ul>
                  {l.warnings.map((w) => (
                    <li key={w} className="error">
                      {w}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// --- FIR ----------------------------------------------------------------------------------------

function ReturnForm({
  form,
  archive,
  onDone,
}: {
  form: WasteForm;
  archive: ArchiveDocument[] | null;
  onDone: () => void;
}) {
  const { base } = useWasteScope();
  const { api } = useSession();
  const refresh = useRefresh();
  const [returnedOn, setReturnedOn] = useState(today());
  const [accepted, setAccepted] = useState('');
  const [documentId, setDocumentId] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/forms/${form.id}/return`, {
        method: 'POST',
        body: { returnedOn, acceptedQuantity: accepted || null, documentId: documentId || null },
      }),
    onSuccess: () => {
      refresh();
      onDone();
    },
  });
  return (
    <form
      aria-label={`Quarta copia del FIR n. ${form.number}`}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label>
        Tornata il
        <input type="date" value={returnedOn} onChange={(e) => setReturnedOn(e.target.value)} />
      </label>
      <label>
        Quantità accettata dall’impianto ({form.unitLabel})
        <input inputMode="decimal" value={accepted} onChange={(e) => setAccepted(e.target.value)} />
      </label>
      <DocSelect
        label="Quarta copia (documento)"
        value={documentId}
        onChange={setDocumentId}
        archive={archive}
      />
      {save.isError && <Problem error={save.error} />}
      <div className="actions">
        <button type="submit" disabled={save.isPending}>
          Registra la quarta copia
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Lascia stare
        </button>
      </div>
    </form>
  );
}

export function FormsTab({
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
  const refresh = useRefresh();
  const types = useConfirmedTypes();
  const partners = usePartners();
  const forms = useQuery({
    queryKey: ['waste', base, 'forms'],
    queryFn: () => api<WasteForm[]>(`${base}/forms`),
  });
  const empty = {
    siteId: '',
    typeId: '',
    number: '',
    transportOn: today(),
    quantity: '',
    unit: 'KG' as WasteUnit,
    estimated: false,
    hazardClasses: '',
    destinationOp: '',
    transporterId: '',
    ownTransport: false,
    plantId: '',
    intermediaryId: '',
    vehiclePlate: '',
    documentId: '',
    notes: '',
  };
  const [draft, setDraft] = useState(empty);
  const [warnings, setWarnings] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    setWarnings(null);
    setAccepted(false);
  };
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/forms`, {
        method: 'POST',
        body: {
          ...draft,
          hazardClasses: draft.hazardClasses
            .split(/[,;\s]+/)
            .map((c) => c.trim())
            .filter(Boolean),
          transporterId: draft.ownTransport ? null : draft.transporterId || null,
          intermediaryId: draft.intermediaryId || null,
          vehiclePlate: draft.vehiclePlate || null,
          documentId: draft.documentId || null,
          notes: draft.notes || null,
          acceptWarnings: accepted,
        },
      }),
    onSuccess: () => {
      setDraft(empty);
      setWarnings(null);
      setAccepted(false);
      refresh();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'WASTE_FORM_WARNINGS') setWarnings(err.message);
    },
  });
  const [open, setOpen] = useState<{ id: string; what: 'return' | 'cancel' } | null>(null);
  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api(`${base}/forms/${id}/cancel`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      setOpen(null);
      refresh();
    },
  });
  const ofKind = (kind: string) => (partners.data ?? []).filter((p) => p.kind === kind);
  return (
    <section>
      <p className="muted">
        I FIR come li ha l’azienda: SinfonIA non li emette e non li vidima. Al salvataggio controlla
        trasportatore e impianto alla data del trasporto e scrive lo scarico nel registro; la quarta
        copia è attesa entro 3 mesi (anche nelle scadenze).
      </p>
      {(data.counts.overdueForms ?? 0) > 0 && (
        <p className="error" role="alert">
          {data.counts.overdueForms} FIR senza quarta copia oltre i 3 mesi: va segnalato.
        </p>
      )}
      {forms.isError && <Problem error={forms.error} />}
      {forms.data && forms.data.length === 0 && <p className="muted">Nessun FIR.</p>}
      {forms.data && forms.data.length > 0 && (
        <ul className="cards">
          {forms.data.map((f) => (
            <li key={f.id} className="card">
              <strong>FIR n. {f.number}</strong> · {italianDate(f.transportOn)} ·{' '}
              <span className={`badge ${f.state === 'OPEN' ? 'warn' : ''}`}>{f.stateLabel}</span>
              {f.overdue && <span className="badge warn"> oltre i 3 mesi</span>}
              <div>
                {f.typeDescription} · {f.eerCode} · {f.quantity} {f.unitLabel}
                {f.estimated ? ' (peso da verificare a destino)' : ''} · {f.destinationOp}
              </div>
              <div className="muted">
                {f.siteName} → {f.plant.name}
                {f.ownTransport
                  ? ' · trasporto in conto proprio'
                  : f.transporter
                    ? ` · trasporta ${f.transporter.name}`
                    : ''}
                {f.intermediary ? ` · intermediario ${f.intermediary.name}` : ''}
              </div>
              {f.state === 'OPEN' && (
                <div>Quarta copia attesa entro il {italianDate(f.returnDueOn)}</div>
              )}
              {f.returnedOn && (
                <div>
                  Quarta copia tornata il {italianDate(f.returnedOn)}
                  {f.acceptedQuantity
                    ? `, accettati ${f.acceptedQuantity} ${f.unitLabel}`
                    : ''}{' '}
                  <DocLink doc={f.returnDocument} />
                </div>
              )}
              {f.quantityDiffers && (
                <p className="error">
                  La quantità accettata è diversa da quella del FIR: annota la rettifica nel
                  registro.
                </p>
              )}
              {f.warnings.length > 0 && (
                <div className="muted">
                  Avvisi accettati al salvataggio: {f.warnings.join('; ')}
                </div>
              )}
              {f.cancelReason && <div className="muted">Annullato: {f.cancelReason}</div>}
              <DocLink doc={f.document} />
              {canManage && f.state === 'OPEN' && !open && (
                <div className="actions">
                  <button type="button" onClick={() => setOpen({ id: f.id, what: 'return' })}>
                    Quarta copia tornata
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setOpen({ id: f.id, what: 'cancel' })}
                  >
                    Annulla il FIR
                  </button>
                </div>
              )}
              {open?.id === f.id && open.what === 'return' && (
                <ReturnForm form={f} archive={archive} onDone={() => setOpen(null)} />
              )}
              {open?.id === f.id && open.what === 'cancel' && (
                <ReasonForm
                  label="Annulla il FIR"
                  pending={cancel.isPending}
                  error={cancel.error}
                  onCancel={() => setOpen(null)}
                  onSubmit={(reason) => cancel.mutate({ id: f.id, reason })}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2>Nuovo FIR</h2>
          <label>
            Numero del FIR
            <input
              value={draft.number}
              maxLength={60}
              onChange={(e) => set('number', e.target.value)}
            />
          </label>
          <SiteTypeFields
            sites={data.sites}
            types={types.data ?? []}
            siteId={draft.siteId}
            typeId={draft.typeId}
            onSite={(v) => set('siteId', v)}
            onType={(v) => set('typeId', v)}
          />
          <label>
            Data del trasporto
            <input
              type="date"
              value={draft.transportOn}
              onChange={(e) => set('transportOn', e.target.value)}
            />
          </label>
          <QuantityFields
            quantity={draft.quantity}
            unit={draft.unit}
            onQuantity={(v) => set('quantity', v)}
            onUnit={(v) => set('unit', v)}
          />
          <label className="check">
            <input
              type="checkbox"
              checked={draft.estimated}
              onChange={(e) => set('estimated', e.target.checked)}
            />
            Peso da verificare a destino
          </label>
          <label>
            Caratteristiche di pericolo (es. HP14)
            <input
              value={draft.hazardClasses}
              onChange={(e) => set('hazardClasses', e.target.value)}
            />
          </label>
          <label>
            Operazione di destino (R1…R13, D1…D15)
            <input
              value={draft.destinationOp}
              maxLength={5}
              onChange={(e) => set('destinationOp', e.target.value)}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.ownTransport}
              onChange={(e) => set('ownTransport', e.target.checked)}
            />
            Trasporto in conto proprio
          </label>
          {!draft.ownTransport && (
            <label>
              Trasportatore
              <select
                value={draft.transporterId}
                onChange={(e) => set('transporterId', e.target.value)}
              >
                <option value="">—</option>
                {ofKind('TRANSPORTER').map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Impianto di destinazione
            <select value={draft.plantId} onChange={(e) => set('plantId', e.target.value)}>
              <option value="">—</option>
              {ofKind('PLANT').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Intermediario (facoltativo)
            <select
              value={draft.intermediaryId}
              onChange={(e) => set('intermediaryId', e.target.value)}
            >
              <option value="">—</option>
              {ofKind('INTERMEDIARY').map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Targa del mezzo
            <input
              value={draft.vehiclePlate}
              maxLength={20}
              onChange={(e) => set('vehiclePlate', e.target.value)}
            />
          </label>
          <DocSelect
            label="Copia del FIR (documento)"
            value={draft.documentId}
            onChange={(v) => set('documentId', v)}
            archive={archive}
          />
          <label>
            Note
            <textarea rows={2} value={draft.notes} onChange={(e) => set('notes', e.target.value)} />
          </label>
          {warnings ? (
            <div role="alert" className="card">
              <p className="error">{warnings}</p>
              <label className="check">
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.target.checked)}
                />
                Ho letto gli avvisi e salvo lo stesso
              </label>
            </div>
          ) : (
            save.isError && <Problem error={save.error} />
          )}
          <button
            type="submit"
            disabled={
              save.isPending ||
              !draft.siteId ||
              !draft.typeId ||
              !draft.plantId ||
              (warnings !== null && !accepted)
            }
          >
            Salva il FIR
          </button>
        </form>
      )}
    </section>
  );
}

// --- deliveries ---------------------------------------------------------------------------------

export function DeliveriesTab({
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
  const refresh = useRefresh();
  const types = useConfirmedTypes();
  const partners = usePartners();
  const deliveries = useQuery({
    queryKey: ['waste', base, 'deliveries'],
    queryFn: () => api<WasteDelivery[]>(`${base}/deliveries`),
  });
  const empty = {
    siteId: '',
    typeId: '',
    partnerId: '',
    deliveredOn: today(),
    quantity: '',
    unit: 'KG' as WasteUnit,
    receiptNumber: '',
    documentId: '',
    notes: '',
  };
  const [draft, setDraft] = useState(empty);
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) =>
    setDraft((d) => ({ ...d, [k]: v }));
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/deliveries`, {
        method: 'POST',
        body: {
          ...draft,
          receiptNumber: draft.receiptNumber || null,
          documentId: draft.documentId || null,
          notes: draft.notes || null,
        },
      }),
    onSuccess: () => {
      setDraft(empty);
      refresh();
    },
  });
  const [cancelling, setCancelling] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api(`${base}/deliveries/${id}/cancel`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      setCancelling(null);
      refresh();
    },
  });
  const collectors = (partners.data ?? []).filter((p) =>
    ['CIRCUIT', 'COLLECTION_CENTER'].includes(p.kind),
  );
  return (
    <section>
      <p className="muted">
        I conferimenti senza FIR a un circuito organizzato di raccolta o a un centro di raccolta,
        con la loro ricevuta: lo scarico si scrive nel registro.
      </p>
      {deliveries.isError && <Problem error={deliveries.error} />}
      {deliveries.data && deliveries.data.length === 0 && (
        <p className="muted">Nessun conferimento.</p>
      )}
      {deliveries.data && deliveries.data.length > 0 && (
        <ul className="cards">
          {deliveries.data.map((d) => (
            <li key={d.id} className={`card${d.cancelled ? ' muted' : ''}`}>
              <strong>{italianDate(d.deliveredOn)}</strong> · {d.partner.name}
              {d.receiptNumber ? ` · ricevuta n. ${d.receiptNumber}` : ''}
              <div>
                {d.typeDescription} · {d.eerCode} · {d.quantity} {d.unitLabel} · {d.siteName}
              </div>
              <DocLink doc={d.document} />
              {d.cancelled && <div className="muted">Annullato: {d.cancelled.reason}</div>}
              {canManage && !d.cancelled && cancelling !== d.id && (
                <button type="button" className="link" onClick={() => setCancelling(d.id)}>
                  Annulla il conferimento
                </button>
              )}
              {cancelling === d.id && (
                <ReasonForm
                  label="Annulla il conferimento"
                  pending={cancel.isPending}
                  error={cancel.error}
                  onCancel={() => setCancelling(null)}
                  onSubmit={(reason) => cancel.mutate({ id: d.id, reason })}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2>Nuovo conferimento</h2>
          {collectors.length === 0 && (
            <p className="muted">
              Aggiungi prima un circuito o un centro di raccolta nella scheda «Trasportatori e
              impianti».
            </p>
          )}
          <SiteTypeFields
            sites={data.sites}
            types={types.data ?? []}
            siteId={draft.siteId}
            typeId={draft.typeId}
            onSite={(v) => set('siteId', v)}
            onType={(v) => set('typeId', v)}
          />
          <label>
            Circuito o centro di raccolta
            <select value={draft.partnerId} onChange={(e) => set('partnerId', e.target.value)}>
              <option value="">—</option>
              {collectors.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Data del conferimento
            <input
              type="date"
              value={draft.deliveredOn}
              onChange={(e) => set('deliveredOn', e.target.value)}
            />
          </label>
          <QuantityFields
            quantity={draft.quantity}
            unit={draft.unit}
            onQuantity={(v) => set('quantity', v)}
            onUnit={(v) => set('unit', v)}
          />
          <label>
            Numero della ricevuta o scheda
            <input
              value={draft.receiptNumber}
              maxLength={60}
              onChange={(e) => set('receiptNumber', e.target.value)}
            />
          </label>
          <DocSelect
            label="Ricevuta (documento)"
            value={draft.documentId}
            onChange={(v) => set('documentId', v)}
            archive={archive}
          />
          <label>
            Note
            <textarea rows={2} value={draft.notes} onChange={(e) => set('notes', e.target.value)} />
          </label>
          {save.isError && <Problem error={save.error} />}
          <button
            type="submit"
            disabled={save.isPending || !draft.siteId || !draft.typeId || !draft.partnerId}
          >
            Registra il conferimento
          </button>
        </form>
      )}
    </section>
  );
}
