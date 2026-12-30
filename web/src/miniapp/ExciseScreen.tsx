import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import {
  dayLabel,
  describeExciseError,
  isXmlFile,
  numberLabel,
  quarterLabel,
  shiftQuarter,
  XML_ACCEPT,
  type ExciseOverview,
  type InvoiceDetail,
  type InvoiceList,
  type RefundView,
  type Vehicle,
} from '../api/excise';
import { InvoiceText } from '../components/InvoiceText';
import { useSession } from '../session/session';

import { BackIcon } from './icons';

import type { Me } from '../api/client';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase ART-A4b (ART-32): the excise refund in the Mini App, for the people of the company. The
 * refund of the quarter and the state of its declaration (read only), the invoices to review (a
 * clean one is validated here; lines are corrected in the dashboard), an invoice uploaded as a PDF
 * or as photos, the vehicles to confirm and the km of the quarter. The approval of the declaration
 * and the km per quadro stay in the dashboard.
 */

function Problem({ error }: { error: unknown }) {
  return (
    <p className="ma-message error" role="alert">
      {describeExciseError(error)}
    </p>
  );
}

const LONG_SIDE = 2400;

/**
 * A photo upright (as the phone took it) and not larger than needed to read it, as JPEG; where
 * the browser cannot do it, the photo as it is.
 */
async function uprightJpeg(file: File): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85),
    );
    return blob ?? file;
  } catch {
    return file;
  }
}

const invoiceTitle = (i: { kind: string; number: string | null; issueDate: string | null }) =>
  `${i.kind === 'CREDIT_NOTE' ? 'Nota di credito' : 'Fattura'}${i.number ? ` n. ${i.number}` : ''}${
    i.issueDate ? ` del ${dayLabel(i.issueDate)}` : ''
  }`;

export function ExciseScreen({ me, label }: { me: Me; label: string }) {
  const { api } = useSession();
  const qc = useQueryClient();
  const key = ['miniapp', 'excise', me.current.orgId];
  const [quarter, setQuarter] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const refund = useQuery({
    queryKey: [...key, 'refund', quarter],
    queryFn: () => api<RefundView>(`/excise/refund${quarter ? `?quarter=${quarter}` : ''}`),
  });
  const shown = refund.data?.quarter ?? quarter;
  const overview = useQuery({
    queryKey: [...key, 'overview', shown],
    queryFn: () => api<ExciseOverview>(`/excise?quarter=${shown}`),
    enabled: shown !== null,
  });
  const invoices = useQuery({
    queryKey: [...key, 'invoices'],
    queryFn: () => api<InvoiceList>('/excise/invoices?state=TO_REVIEW'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const view = refund.data;
  const canManage = overview.data?.canManage ?? invoices.data?.canManage ?? false;
  const toConfirm = (overview.data?.vehicles ?? []).filter(
    (v) => !v.archived && v.status === 'TO_CONFIRM',
  );
  const missing = new Set(overview.data?.missingReadings ?? []);
  const withoutKm = (overview.data?.vehicles ?? []).filter((v) => missing.has(v.plate));

  return (
    <>
      <header className="ma-panel-head">
        <Link to="/tg" className="ma-iconbtn" aria-label="Torna a Oggi">
          <BackIcon />
        </Link>
        <h1>{label}</h1>
        <span style={{ width: 44 }} aria-hidden="true" />
      </header>

      <section className="ma-list" aria-label="Rimborso del trimestre">
        <div className="ma-list-head">
          <h2>{shown ? quarterLabel(shown) : 'Rimborso del trimestre'}</h2>
        </div>
        <div className="ma-actions-row">
          <button
            type="button"
            className="secondary"
            disabled={!shown}
            onClick={() => shown && setQuarter(shiftQuarter(shown, -1))}
          >
            ← Prima
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!shown}
            onClick={() => shown && setQuarter(shiftQuarter(shown, 1))}
          >
            Dopo →
          </button>
        </div>
        {refund.isError && <Problem error={refund.error} />}
        {view && !view.rateTable && (
          <p className="ma-muted">Tabella aliquote del trimestre non ancora pubblicata.</p>
        )}
        {view?.rateTable && (
          <>
            <div className="ma-row">
              <span className="ma-row-title">
                Rimborso
                <small className="ma-row-sub">
                  {numberLabel(view.totals.liters)} litri di gasolio
                </small>
              </span>
              <span className="ma-row-when">{numberLabel(view.totals.refund)} €</span>
            </div>
            <div className="ma-row">
              <span className="ma-row-title">
                Dichiarazione
                <small className="ma-row-sub">
                  {view.current
                    ? `versione ${view.current.version} approvata${
                        view.current.sent ? `, inviata il ${dayLabel(view.current.sent.date)}` : ''
                      }${view.changed ? ' · il calcolo di oggi è cambiato' : ''}`
                    : view.blocking > 0
                      ? `${view.blocking} ${view.blocking === 1 ? 'anomalia' : 'anomalie'} da risolvere`
                      : 'pronta: si approva nella dashboard'}
                </small>
              </span>
            </div>
            {view.anomalies
              .filter((a) => a.blocking)
              .slice(0, 5)
              .map((a, i) => (
                <div key={`${a.code}-${i}`} className="ma-row">
                  <span className="ma-row-title">
                    <small className="ma-row-sub error">{a.message}</small>
                  </span>
                </div>
              ))}
          </>
        )}
      </section>

      {open ? (
        <InvoiceView
          id={open}
          canManage={canManage}
          onClose={() => setOpen(null)}
          onDone={refresh}
        />
      ) : (
        <section className="ma-list" aria-label="Fatture da rivedere">
          <div className="ma-list-head">
            <h2>Fatture da rivedere</h2>
          </div>
          {invoices.isError && <Problem error={invoices.error} />}
          {invoices.data && invoices.data.invoices.length === 0 && (
            <p className="ma-muted">Nessuna fattura da rivedere.</p>
          )}
          {(invoices.data?.invoices ?? []).map((i) => (
            <button key={i.id} type="button" className="ma-row" onClick={() => setOpen(i.id)}>
              <span className="ma-row-title">
                {invoiceTitle(i)}
                <small className="ma-row-sub">
                  {i.supplier ?? 'fornitore non nel catalogo'} ·{' '}
                  {i.blocking > 0 ? `${i.blocking} da risolvere` : 'nessun blocco'}
                </small>
              </span>
              <span className="ma-row-when">{numberLabel(i.dieselLiters)} L</span>
            </button>
          ))}
        </section>
      )}

      {canManage && (
        <UploadInvoice onDone={refresh} onOpen={setOpen} xml={invoices.data?.xml ?? false} />
      )}

      {canManage && toConfirm.length > 0 && (
        <section className="ma-list" aria-label="Mezzi da confermare">
          <div className="ma-list-head">
            <h2>Mezzi da confermare</h2>
          </div>
          {toConfirm.map((v) => (
            <ConfirmVehicle key={v.id} vehicle={v} onDone={refresh} />
          ))}
        </section>
      )}

      {canManage && shown && withoutKm.length > 0 && (
        <section className="ma-list" aria-label="Km del trimestre">
          <div className="ma-list-head">
            <h2>Km del trimestre</h2>
          </div>
          {withoutKm.map((v) => (
            <KmReading key={v.id} vehicle={v} quarter={shown} onDone={refresh} />
          ))}
        </section>
      )}

      <p className="ma-muted">
        I km per quadro, le correzioni delle righe e l’approvazione della dichiarazione si fanno
        nella dashboard.
      </p>
    </>
  );
}

function InvoiceView({
  id,
  canManage,
  onClose,
  onDone,
}: {
  id: string;
  canManage: boolean;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { api } = useSession();
  const detail = useQuery({
    queryKey: ['miniapp', 'excise', 'invoice', id],
    queryFn: () => api<InvoiceDetail>(`/excise/invoices/${id}`),
  });
  const [showText, setShowText] = useState(false);
  const validate = useMutation({
    mutationFn: () => api<InvoiceDetail>(`/excise/invoices/${id}/validate`, { method: 'POST' }),
    onSuccess: async () => {
      await onDone();
      onClose();
    },
  });
  const inv = detail.data;
  return (
    <section className="ma-list" aria-label="Fattura">
      <div className="ma-list-head">
        <h2>{inv ? invoiceTitle(inv) : 'Fattura'}</h2>
        <button type="button" className="ma-link" onClick={onClose}>
          Chiudi
        </button>
      </div>
      {detail.isError && <Problem error={detail.error} />}
      {inv && (
        <>
          <p className="ma-muted">
            {inv.supplier ?? 'Fornitore non nel catalogo'} · gasolio {numberLabel(inv.dieselLiters)}{' '}
            litri · {inv.stateLabel}
          </p>
          {inv.issues.length === 0 && <p className="ma-muted">Tutti i controlli sono passati.</p>}
          {inv.issues.map((i, n) => (
            <div key={`${i.code}-${n}`} className="ma-row">
              <span className="ma-row-title">
                <small
                  className={`ma-row-sub${i.severity === 'BLOCKING' && !i.accepted ? ' error' : ''}`}
                >
                  {i.severity === 'BLOCKING' && !i.accepted ? 'Da risolvere: ' : 'Avviso: '}
                  {i.message}
                </small>
              </span>
            </div>
          ))}
          {canManage && inv.state === 'TO_REVIEW' && inv.blocking === 0 && (
            <button
              type="button"
              className="ma-primary"
              disabled={validate.isPending}
              onClick={() => validate.mutate()}
            >
              Valida la fattura
            </button>
          )}
          {inv.blocking > 0 && (
            <p className="ma-muted">
              Le righe si correggono nella dashboard, accanto alla fattura.
            </p>
          )}
          {validate.isError && <Problem error={validate.error} />}
          {inv.format === 'XML' && inv.documentId && (
            <>
              <button type="button" className="ma-link" onClick={() => setShowText(!showText)}>
                {showText ? 'Nascondi la fattura' : 'Leggi la fattura'}
              </button>
              {showText && <InvoiceText path={`/excise/invoices/${id}/text`} />}
            </>
          )}
        </>
      )}
    </section>
  );
}

function UploadInvoice({
  onDone,
  onOpen,
  xml,
}: {
  onDone: () => Promise<void>;
  onOpen: (id: string) => void;
  /** SPE F4: electronic invoices can be uploaded. */
  xml: boolean;
}) {
  const { api } = useSession();
  const [files, setFiles] = useState<File[]>([]);
  const [inputKey, setInputKey] = useState(0);
  const [result, setResult] = useState<InvoiceDetail | null>(null);
  const upload = useMutation({
    mutationFn: async () => {
      // An XML often comes from a phone without its type: known by its name.
      const documents = files.filter((f) => f.type === 'application/pdf' || (xml && isXmlFile(f)));
      const form = new FormData();
      if (documents.length > 0) {
        if (files.length > 1) {
          throw new Error(
            `Carica un solo ${xml ? 'file PDF o XML' : 'PDF'}, oppure le foto della stessa fattura`,
          );
        }
        form.append('file', documents[0], documents[0].name);
        return api<InvoiceDetail>('/excise/invoices', { method: 'POST', form });
      }
      for (const [i, f] of files.entries()) {
        form.append('file', await uprightJpeg(f), `foto-${i + 1}.jpg`);
      }
      return api<InvoiceDetail>('/excise/invoices/photos', { method: 'POST', form });
    },
    onSuccess: async (inv) => {
      setResult(inv);
      setFiles([]);
      setInputKey((k) => k + 1);
      await onDone();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setResult(null);
    if (files.length > 0) upload.mutate();
  };
  return (
    <form className="ma-form" aria-label="Carica una fattura" onSubmit={submit}>
      <h2>Carica una fattura</h2>
      <label>
        {files.length > 0
          ? `📎 ${files.length === 1 ? files[0].name : `${files.length} foto`}`
          : `📷 Il PDF${xml ? ' o l’XML' : ''} della fattura, oppure le foto (anche più pagine)`}
        <input
          key={inputKey}
          type="file"
          accept={`image/*,application/pdf${xml ? `,${XML_ACCEPT}` : ''}`}
          multiple
          onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 6))}
        />
      </label>
      <button
        type="submit"
        className="ma-primary"
        disabled={files.length === 0 || upload.isPending}
      >
        {upload.isPending ? 'Lettura della fattura…' : 'Carica'}
      </button>
      {upload.isError &&
        (upload.error instanceof Error && !('code' in upload.error) ? (
          <p className="ma-message error" role="alert">
            {upload.error.message}
          </p>
        ) : (
          <Problem error={upload.error} />
        ))}
      {result && (
        <p className="ma-message" role="status">
          {invoiceTitle(result)}:{' '}
          {result.state === 'VALIDATED' ? 'in ordine, conta subito.' : 'da rivedere.'}{' '}
          {result.state !== 'VALIDATED' && (
            <button type="button" className="ma-link" onClick={() => onOpen(result.id)}>
              Apri
            </button>
          )}
        </p>
      )}
    </form>
  );
}

function ConfirmVehicle({ vehicle, onDone }: { vehicle: Vehicle; onDone: () => Promise<void> }) {
  const { api } = useSession();
  const [euro, setEuro] = useState(vehicle.euroClass === null ? '' : String(vehicle.euroClass));
  const [mass, setMass] = useState(vehicle.maxMassKg === null ? '' : String(vehicle.maxMassKg));
  const confirm = useMutation({
    mutationFn: async () => {
      await api(`/excise/vehicles/${vehicle.id}`, {
        method: 'PUT',
        body: {
          plate: vehicle.plate,
          kind: vehicle.kind,
          euroClass: euro === '' ? null : Number(euro),
          maxMassKg: mass.replace(/[.\s]/g, '') || null,
          special: vehicle.special,
          notes: vehicle.notes,
        },
      });
      await api(`/excise/vehicles/${vehicle.id}/confirm`, { method: 'POST' });
    },
    onSuccess: onDone,
  });
  return (
    <form
      className="ma-form"
      aria-label={`Conferma ${vehicle.plate}`}
      onSubmit={(e) => {
        e.preventDefault();
        confirm.mutate();
      }}
    >
      <strong>
        {vehicle.plate} · {vehicle.kindLabel}
      </strong>
      <label>
        Classe Euro
        <select value={euro} onChange={(e) => setEuro(e.target.value)}>
          <option value="">—</option>
          {[0, 1, 2, 3, 4, 5, 6].map((n) => (
            <option key={n} value={n}>
              Euro {n}
            </option>
          ))}
        </select>
      </label>
      <label>
        Massa complessiva (kg)
        <input inputMode="numeric" value={mass} onChange={(e) => setMass(e.target.value)} />
      </label>
      <button type="submit" className="ma-primary" disabled={confirm.isPending}>
        Conferma {vehicle.plate}
      </button>
      {confirm.isError && <Problem error={confirm.error} />}
    </form>
  );
}

function KmReading({
  vehicle,
  quarter,
  onDone,
}: {
  vehicle: Vehicle;
  quarter: string;
  onDone: () => Promise<void>;
}) {
  const { api } = useSession();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const unit = vehicle.unit === 'HOURS' ? 'ore' : 'km';
  const save = useMutation({
    mutationFn: () =>
      api('/excise/km', {
        method: 'POST',
        body: {
          vehicleId: vehicle.id,
          quarter,
          // As typed: the server tells the dot of the thousands from the one of the decimals.
          start,
          end,
          source: 'Mini App',
        },
      }),
    onSuccess: onDone,
  });
  return (
    <form
      className="ma-form"
      aria-label={`Km di ${vehicle.plate}`}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <strong>{vehicle.plate}</strong>
      <label>
        {unit === 'ore' ? 'Ore' : 'Km'} a inizio trimestre
        <input inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} />
      </label>
      <label>
        {unit === 'ore' ? 'Ore' : 'Km'} a fine trimestre
        <input inputMode="decimal" value={end} onChange={(e) => setEnd(e.target.value)} />
      </label>
      <button type="submit" className="ma-primary" disabled={!start || !end || save.isPending}>
        Salva i {unit} di {vehicle.plate}
      </button>
      {save.isError && <Problem error={save.error} />}
    </form>
  );
}
