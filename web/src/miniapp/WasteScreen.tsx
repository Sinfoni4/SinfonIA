import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { allows, allowsAll, type Me } from '../api/client';
import { daysLabel, deadlinesQuery, type Deadline } from '../api/compliance';
import {
  describeWasteError,
  WASTE_UNIT_LABELS,
  type StockLine,
  type WasteForm,
  type WasteOverview,
  type WasteType,
  type WasteUnit,
} from '../api/waste';
import { useSession } from '../session/session';

import { BackIcon, PlusIcon } from './icons';

import type { ArchiveDocumentDetail } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7B-3 (AGR-09): waste in the Mini App. What is in storage and by when it must leave, the
 * deadlines of waste still open, a load written in a few taps, and the fourth copy of a FIR
 * registered when it comes back, with a photo of it. The reminders come from the deadlines, as
 * for everything else; the rest (FIR, deliveries, exports) is in the dashboard.
 */

type View = { mode: 'home' } | { mode: 'load' } | { mode: 'return'; form: WasteForm };

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const it = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');
const amount = (q: string) => Number(q).toLocaleString('it-IT', { maximumFractionDigits: 3 });

function Problem({ error }: { error: unknown }) {
  return (
    <p className="ma-message error" role="alert">
      {describeWasteError(error)}
    </p>
  );
}

function Head({
  title,
  onBack,
  action,
}: {
  title: string;
  onBack?: () => void;
  action?: React.ReactNode;
}) {
  return (
    <header className="ma-panel-head">
      {onBack ? (
        <button type="button" className="ma-iconbtn" aria-label="Indietro" onClick={onBack}>
          <BackIcon />
        </button>
      ) : (
        <Link to="/tg" className="ma-iconbtn" aria-label="Torna a Oggi">
          <BackIcon />
        </Link>
      )}
      <h1>{title}</h1>
      {action ?? <span style={{ width: 44 }} aria-hidden="true" />}
    </header>
  );
}

export function WasteScreen({ me, label }: { me: Me; label: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const canManage = allowsAll(me, 'waste_records.manage');
  const [view, setView] = useState<View>({ mode: 'home' });
  const key = ['miniapp', 'waste', me.current.orgId];
  const stock = useQuery({
    queryKey: [...key, 'stock'],
    queryFn: () => api<StockLine[]>('/waste/stock'),
  });
  const forms = useQuery({
    queryKey: [...key, 'forms'],
    queryFn: () => api<WasteForm[]>('/waste/forms'),
  });
  const deadlines = useQuery({
    queryKey: [...key, 'deadlines'],
    queryFn: () => api<Deadline[]>(deadlinesQuery({ status: 'OPEN', category: 'RIFIUTI' })),
    enabled: allows(me, 'compliance.read'),
    retry: false,
  });
  const home = async () => {
    setView({ mode: 'home' });
    await queryClient.invalidateQueries({ queryKey: key });
  };

  if (view.mode === 'load') {
    return (
      <>
        <Head title="Nuovo carico" onBack={() => setView({ mode: 'home' })} />
        <section className="ma-list">
          <LoadForm me={me} onDone={home} />
        </section>
      </>
    );
  }
  if (view.mode === 'return') {
    return (
      <>
        <Head title={`FIR n. ${view.form.number}`} onBack={() => setView({ mode: 'home' })} />
        <section className="ma-list">
          <ReturnForm form={view.form} onDone={home} />
        </section>
      </>
    );
  }

  const inStock = (stock.data ?? []).filter((s) => Number(s.balance) > 0);
  const awaited = (forms.data ?? []).filter((f) => f.state === 'OPEN');
  return (
    <>
      <Head
        title={label}
        action={
          canManage ? (
            <button
              type="button"
              className="ma-iconbtn"
              aria-label="Nuovo carico"
              onClick={() => setView({ mode: 'load' })}
            >
              <PlusIcon />
            </button>
          ) : undefined
        }
      />
      <section className="ma-list" aria-label="Scadenze dei rifiuti">
        <div className="ma-list-head">
          <h2>Da fare</h2>
        </div>
        {deadlines.isError && <Problem error={deadlines.error} />}
        {deadlines.data?.length === 0 && <p className="ma-muted">Nessuna scadenza aperta.</p>}
        {(deadlines.data ?? []).slice(0, 10).map((d) => (
          <div key={d.id} className="ma-row">
            <span className="ma-row-title">{d.title}</span>
            <span className={`ma-row-when${d.daysLeft < 0 ? ' error' : ''}`}>
              {daysLabel(d.daysLeft)}
            </span>
          </div>
        ))}
      </section>
      <section className="ma-list" aria-label="Giacenze">
        <div className="ma-list-head">
          <h2>In deposito</h2>
        </div>
        {stock.isError && <Problem error={stock.error} />}
        {stock.isPending && <p className="ma-muted">Caricamento…</p>}
        {stock.data && inStock.length === 0 && (
          <p className="ma-muted">Nessun rifiuto in deposito.</p>
        )}
        {inStock.map((s) => (
          <div key={`${s.siteId}-${s.typeId}-${s.unit}`} className="ma-row">
            <span className="ma-row-title">
              {s.typeDescription}
              <small className="ma-row-sub">
                {[s.eerCode, s.siteName].filter(Boolean).join(' · ')}
                {s.leaveBy ? ` · da avviare entro il ${it(s.leaveBy)}` : ''}
              </small>
            </span>
            <span className={`ma-row-when${s.warnings.length > 0 ? ' error' : ''}`}>
              {amount(s.balance)} {s.unitLabel}
            </span>
          </div>
        ))}
      </section>
      <section className="ma-list" aria-label="FIR in attesa della quarta copia">
        <div className="ma-list-head">
          <h2>Quarta copia attesa</h2>
        </div>
        {forms.isError && <Problem error={forms.error} />}
        {forms.data && awaited.length === 0 && (
          <p className="ma-muted">Nessun FIR in attesa della quarta copia.</p>
        )}
        {awaited.map((f) => (
          <button
            key={f.id}
            type="button"
            className="ma-row"
            disabled={!canManage}
            onClick={() => setView({ mode: 'return', form: f })}
          >
            <span className="ma-row-title">
              FIR n. {f.number}
              <small className="ma-row-sub">
                {f.typeDescription} · {amount(f.quantity)} {f.unitLabel} · {f.plant.name}
              </small>
            </span>
            <span className={`ma-row-when${f.overdue ? ' error' : ''}`}>
              entro il {it(f.returnDueOn)}
            </span>
          </button>
        ))}
      </section>
    </>
  );
}

/** A load in a few taps: only the types with a confirmed EER code can be written. */
function LoadForm({ me, onDone }: { me: Me; onDone: () => Promise<void> }) {
  const { api } = useSession();
  const overview = useQuery({
    queryKey: ['miniapp', 'waste', me.current.orgId, 'overview'],
    queryFn: () => api<WasteOverview>('/waste'),
  });
  const types = useQuery({
    queryKey: ['miniapp', 'waste', me.current.orgId, 'types'],
    queryFn: () => api<WasteType[]>('/waste/types'),
    select: (all) => all.filter((t) => t.eerCode && t.confirmedAt && !t.archivedAt),
  });
  const sites = (overview.data?.sites ?? []).filter((s) => !s.archivedAt);
  const [siteId, setSiteId] = useState('');
  const [typeId, setTypeId] = useState('');
  const [on, setOn] = useState(today());
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState<WasteUnit>('KG');
  const site = siteId || (sites.length === 1 ? sites[0].id : '');
  const choices = (types.data ?? []).filter((t) => !t.siteId || t.siteId === site);
  const save = useMutation({
    mutationFn: () =>
      api('/waste/register', {
        method: 'POST',
        body: { siteId: site, typeId, movement: 'LOAD', operationOn: on, quantity, unit },
      }),
    onSuccess: onDone,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form className="ma-form" onSubmit={submit}>
      {sites.length > 1 && (
        <label>
          Sede
          <select
            value={siteId}
            onChange={(e) => {
              setSiteId(e.target.value);
              setTypeId('');
            }}
          >
            <option value="">—</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Rifiuto
        <select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
          <option value="">—</option>
          {choices.map((t) => (
            <option key={t.id} value={t.id}>
              {t.description} · {t.eerCode}
            </option>
          ))}
        </select>
      </label>
      {types.data && choices.length === 0 && (
        <p className="ma-muted">
          Nessun rifiuto con il codice EER confermato: si conferma dalla dashboard.
        </p>
      )}
      <label>
        Data
        <input type="date" max={today()} value={on} onChange={(e) => setOn(e.target.value)} />
      </label>
      <label>
        Quantità
        <input
          type="text"
          inputMode="decimal"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
      </label>
      <label>
        Unità
        <select value={unit} onChange={(e) => setUnit(e.target.value as WasteUnit)}>
          {(Object.keys(WASTE_UNIT_LABELS) as WasteUnit[]).map((u) => (
            <option key={u} value={u}>
              {WASTE_UNIT_LABELS[u]}
            </option>
          ))}
        </select>
      </label>
      {save.isError && <Problem error={save.error} />}
      <button
        type="submit"
        className="ma-primary"
        disabled={!site || !typeId || !quantity.trim() || save.isPending}
      >
        {save.isPending ? 'Salvo…' : 'Scrivi il carico'}
      </button>
      <p className="ma-muted">
        Il carico va nel registro con il suo numero: non si modifica, si annulla con un motivo.
      </p>
    </form>
  );
}

/** The fourth copy is back: its date, the weight accepted if different, a photo of it. */
function ReturnForm({ form, onDone }: { form: WasteForm; onDone: () => Promise<void> }) {
  const { api } = useSession();
  const [on, setOn] = useState(today());
  const [accepted, setAccepted] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  // A photo already in the archive is not uploaded again when the return is tried once more.
  const [uploaded, setUploaded] = useState<{ file: File; id: string } | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      let documentId: string | null = null;
      if (photo && uploaded?.file === photo) {
        documentId = uploaded.id;
      } else if (photo) {
        const upload = new FormData();
        upload.append('file', photo);
        upload.append('hint', `Quarta copia del FIR n. ${form.number}`);
        documentId = (
          await api<ArchiveDocumentDetail>('/documents', { method: 'POST', form: upload })
        ).id;
        setUploaded({ file: photo, id: documentId });
      }
      return api(`/waste/forms/${form.id}/return`, {
        method: 'POST',
        body: {
          returnedOn: on,
          ...(accepted.trim() ? { acceptedQuantity: accepted.trim() } : {}),
          documentId,
        },
      });
    },
    onSuccess: onDone,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form className="ma-form" onSubmit={submit}>
      <p className="ma-muted">
        {form.typeDescription} · {amount(form.quantity)} {form.unitLabel} · trasporto del{' '}
        {it(form.transportOn)} · {form.plant.name}
      </p>
      <label>
        Tornata il
        <input
          type="date"
          min={form.transportOn.slice(0, 10)}
          max={today()}
          value={on}
          onChange={(e) => setOn(e.target.value)}
        />
      </label>
      <label>
        {`Quantità accettata dall’impianto, se diversa (${form.unitLabel})`}
        <input
          type="text"
          inputMode="decimal"
          value={accepted}
          onChange={(e) => setAccepted(e.target.value)}
        />
      </label>
      <label>
        {photo ? `📎 ${photo.name}` : 'Foto o PDF della quarta copia'}
        <input
          type="file"
          accept="image/*,application/pdf"
          capture="environment"
          onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
        />
      </label>
      {save.isError && <Problem error={save.error} />}
      <button type="submit" className="ma-primary" disabled={save.isPending}>
        {save.isPending ? 'Salvo…' : 'Registra la quarta copia'}
      </button>
      <p className="ma-muted">La foto va nell’archivio dei documenti, collegata al FIR.</p>
    </form>
  );
}
