import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';

import { LeaveGuard } from './leave';
import { ModuleFrame, registerKey } from './ModuleScreen';
import { FilePicker, Notice, Problem, Row, Rows, Section, Uncertain } from './parts';
import { uprightJpeg } from './upright';

import type { ModulePageProps } from './parts';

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
  type InvoiceTextView,
  type RefundView,
  type Vehicle,
} from '@/api/excise';
import { momentLabel } from '@/api/practices';
import { PHOTO_TYPES, uncertain } from '@/api/send-file';
import { LoadProblem } from '@/design-system/LoadProblem';
import { useSend } from '@/lib/useSend';
import { useMe, useSession } from '@/session/session';

/**
 * Rimborso accise: il rimborso del trimestre e lo stato della dichiarazione, le fatture da
 * rivedere, una fattura nuova da PDF o da foto, i mezzi da confermare, i km. Le righe delle
 * fatture, i km per quadro e l'approvazione stanno nella dashboard.
 */

const PATH = '/moduli/excise_refund';
/** Quante foto accetta il server per una fattura. */
const MAX_PHOTOS = 6;

const invoiceTitle = (i: { kind: string; number: string | null; issueDate: string | null }) =>
  `${i.kind === 'CREDIT_NOTE' ? 'Nota di credito' : 'Fattura'}${i.number ? ` n. ${i.number}` : ''}${
    i.issueDate ? ` del ${dayLabel(i.issueDate)}` : ''
  }`;

const useKey = () => registerKey(useMe().current.orgId, 'excise_refund');

function useToReview() {
  const { api } = useSession();
  return useQuery({
    queryKey: [...useKey(), 'invoices'],
    queryFn: () => api<InvoiceList>('/excise/invoices?state=TO_REVIEW'),
  });
}

export function ExcisePage({ module }: ModulePageProps) {
  const { api } = useSession();
  const key = useKey();
  // Il trimestre sta nell'indirizzo: tornando da una fattura si ritrova lo stesso.
  const [params, setParams] = useSearchParams();
  const quarter = params.get('trimestre');
  const refund = useQuery({
    queryKey: [...key, 'refund', quarter],
    queryFn: () =>
      api<RefundView>(
        `/excise/refund${quarter ? `?${new URLSearchParams({ quarter }).toString()}` : ''}`,
      ),
  });
  const shown = refund.data?.quarter ?? quarter;
  const overview = useQuery({
    queryKey: [...key, 'overview', shown],
    queryFn: () =>
      api<ExciseOverview>(`/excise?${new URLSearchParams({ quarter: shown ?? '' }).toString()}`),
    enabled: shown !== null,
  });
  const invoices = useToReview();
  const view = refund.data;
  const list = invoices.data?.invoices ?? [];
  const canManage = invoices.data?.canManage ?? false;
  const vehicles = (overview.data?.vehicles ?? []).filter((v) => !v.archived);
  const toConfirm = vehicles.filter((v) => v.status === 'TO_CONFIRM');
  const missing = new Set(overview.data?.missingReadings ?? []);
  const withoutKm = vehicles.filter((v) => missing.has(v.plate));
  const go = (by: number) =>
    shown && setParams({ trimestre: shiftQuarter(shown, by) }, { replace: true });
  return (
    <ModuleFrame module={module} title={module.label} backTo="/">
      {canManage && (
        <Link className="documenti-open module__link" to={`${PATH}/nuova`}>
          Carica una fattura
        </Link>
      )}
      <Section
        title={shown ? quarterLabel(shown) : 'Rimborso del trimestre'}
        query={refund}
        describe={describeExciseError}
        empty={view && !view.rateTable && 'Tabella aliquote del trimestre non ancora pubblicata.'}
      >
        <div className="file-opener__actions">
          <button type="button" className="documenti-back" disabled={!shown} onClick={() => go(-1)}>
            Precedente
          </button>
          <button type="button" className="documenti-back" disabled={!shown} onClick={() => go(1)}>
            Successivo
          </button>
        </div>
        {view?.rateTable && (
          <Rows label="Rimborso del trimestre">
            <Row
              title="Rimborso"
              notes={[`${numberLabel(view.totals.liters)} litri di gasolio`]}
              side={`${numberLabel(view.totals.refund)} €`}
            />
            <Row title="Dichiarazione" notes={[declarationText(view)]} />
          </Rows>
        )}
        {view?.rateTable && view.anomalies.some((a) => a.blocking) && (
          <ul className="entry-form__latest documenti-note" aria-label="Da risolvere">
            {view.anomalies
              .filter((a) => a.blocking)
              .slice(0, 5)
              .map((a, i) => (
                <li key={`${a.code}-${i}`}>{a.message}</li>
              ))}
          </ul>
        )}
      </Section>
      <Section
        title="Fatture da rivedere"
        query={invoices}
        describe={describeExciseError}
        empty={list.length === 0 && 'Nessuna fattura da rivedere.'}
      >
        {list.length > 0 && (
          <Rows label="Fatture da rivedere">
            {list.map((i) => (
              <Row
                key={i.id}
                to={`${PATH}/${i.id}`}
                title={invoiceTitle(i)}
                notes={[
                  `${i.supplier ?? 'fornitore non nel catalogo'} · ${
                    i.blocking > 0 ? `${i.blocking} da risolvere` : 'nessun blocco'
                  }`,
                ]}
                side={`${numberLabel(i.dieselLiters)} L`}
              />
            ))}
          </Rows>
        )}
      </Section>
      {overview.isError && !overview.data && (
        <Section title="Mezzi e km" query={overview} describe={describeExciseError} />
      )}
      {canManage && toConfirm.length > 0 && (
        <Section title="Mezzi da confermare">
          {toConfirm.map((v) => (
            <ConfirmVehicle key={v.id} vehicle={v} />
          ))}
        </Section>
      )}
      {canManage && shown && withoutKm.length > 0 && (
        <Section title="Km del trimestre">
          {withoutKm.map((v) => (
            <KmForm key={`${v.id}-${shown}`} vehicle={v} quarter={shown} />
          ))}
        </Section>
      )}
      <p className="documenti-note module__actions">
        I km per quadro, le correzioni delle righe e l’approvazione della dichiarazione si fanno
        nella dashboard.
      </p>
    </ModuleFrame>
  );
}

function declarationText(view: RefundView): string {
  if (view.current) {
    const { version, sent } = view.current;
    return `versione ${version} approvata${sent ? `, inviata il ${dayLabel(sent.date)}` : ''}${
      view.changed ? ' · il calcolo di oggi è cambiato' : ''
    }`;
  }
  if (view.blocking > 0) {
    return `${view.blocking} ${view.blocking === 1 ? 'anomalia' : 'anomalie'} da risolvere`;
  }
  return 'pronta: si approva nella dashboard';
}

function ConfirmVehicle({ vehicle }: { vehicle: Vehicle }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = useKey();
  const [euro, setEuro] = useState(vehicle.euroClass === null ? '' : String(vehicle.euroClass));
  const [mass, setMass] = useState(vehicle.maxMassKg === null ? '' : String(vehicle.maxMassKg));
  const confirm = useSend({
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
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  return (
    <form
      className="entry-form documenti-panel"
      noValidate
      aria-label={`Conferma ${vehicle.plate}`}
      onSubmit={(e) => {
        e.preventDefault();
        confirm.mutate();
      }}
    >
      <h3 className="documenti-panel__title">{vehicle.plate}</h3>
      <p className="documenti-panel__meta">{vehicle.kindLabel}</p>
      <fieldset disabled={confirm.isPending}>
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
          <input
            inputMode="numeric"
            autoComplete="off"
            maxLength={9}
            value={mass}
            onChange={(e) => setMass(e.target.value)}
          />
        </label>
        {confirm.isError && <Problem>{describeExciseError(confirm.error)}</Problem>}
        <button type="submit" className="documenti-open">
          {confirm.isPending ? 'Salvataggio…' : `Conferma ${vehicle.plate}`}
        </button>
      </fieldset>
    </form>
  );
}

function KmForm({ vehicle, quarter }: { vehicle: Vehicle; quarter: string }) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = useKey();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const unit = vehicle.unit === 'HOURS' ? 'ore' : 'km';
  const name = vehicle.unit === 'HOURS' ? 'Ore' : 'Km';
  const save = useSend({
    mutationFn: () =>
      api('/excise/km', {
        method: 'POST',
        // I numeri come sono scritti: il server distingue le migliaia dai decimali.
        body: { vehicleId: vehicle.id, quarter, start, end, source: 'App per il telefono' },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const field = (label: string, value: string, set: (value: string) => void) => (
    <label>
      {label}
      <input
        inputMode="decimal"
        autoComplete="off"
        maxLength={14}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
  return (
    <form
      className="entry-form documenti-panel"
      noValidate
      aria-label={`${name} di ${vehicle.plate}`}
      onSubmit={(e) => {
        e.preventDefault();
        const wrong = start.trim() && end.trim() ? null : 'Scrivi tutti e due i numeri.';
        setProblem(wrong);
        if (!wrong) save.mutate();
      }}
    >
      <h3 className="documenti-panel__title">{vehicle.plate}</h3>
      <fieldset disabled={save.isPending}>
        {field(`${name} a inizio trimestre`, start, setStart)}
        {field(`${name} a fine trimestre`, end, setEnd)}
        {(problem || save.isError) && (
          <Problem>{problem ?? describeExciseError(save.error)}</Problem>
        )}
        <button type="submit" className="documenti-open">
          {save.isPending ? 'Salvataggio…' : `Salva ${unit === 'ore' ? 'le ore' : 'i km'}`}
        </button>
      </fieldset>
    </form>
  );
}

/** Una fattura nuova: un PDF (o un XML, se acceso), oppure le foto delle sue pagine. */
export function ExciseUploadPage({ module }: ModulePageProps) {
  const invoices = useToReview();
  if (invoices.data && !invoices.data.canManage) return <Navigate to={PATH} replace />;
  return (
    <ModuleFrame module={module} title="Carica una fattura" backTo={PATH}>
      {invoices.isPending && <p className="documenti__status">Caricamento…</p>}
      {invoices.isError && !invoices.data && (
        <LoadProblem
          error={invoices.error}
          describe={describeExciseError}
          onRetry={() => void invoices.refetch()}
        />
      )}
      {invoices.data && <UploadForm xml={invoices.data.xml ?? false} />}
    </ModuleFrame>
  );
}

const MAX_BYTES = 10 * 1024 * 1024;
const isPdf = (f: File) => f.type === 'application/pdf' || (!f.type && /\.pdf$/i.test(f.name));

function UploadForm({ xml }: { xml: boolean }) {
  const { api } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const key = useKey();
  const [files, setFiles] = useState<File[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const done = useRef(false);
  const isDocument = (f: File) => isPdf(f) || (xml && isXmlFile(f));
  const latest = useQuery({
    queryKey: [...key, 'latest'],
    queryFn: () => api<InvoiceList>('/excise/invoices'),
    enabled: false,
  });
  const upload = useSend({
    mutationFn: async () => {
      const form = new FormData();
      const document = files.find(isDocument);
      if (document) {
        form.append('file', document, document.name);
        return api<InvoiceDetail>('/excise/invoices', { method: 'POST', form });
      }
      for (const [i, f] of files.entries()) {
        form.append('file', await uprightJpeg(f), `foto-${i + 1}.jpg`);
      }
      return api<InvoiceDetail>('/excise/invoices/photos', { method: 'POST', form });
    },
    onSuccess: (invoice) => {
      done.current = true;
      void queryClient.invalidateQueries({ queryKey: key });
      void navigate(`${PATH}/${invoice.id}`, { replace: true, state: { uploaded: true } });
    },
  });
  /** Perché un file non si aggiunge a quelli già scelti. */
  const refusal = (file: File, now: File[]): string | null => {
    if (file.size === 0) return 'Il file è vuoto.';
    if (isDocument(file)) {
      if (now.length > 0) return 'Un PDF si carica da solo: togli prima gli altri file.';
      return file.size > MAX_BYTES ? 'Il file è troppo grande: il massimo è 10 MB.' : null;
    }
    if (!PHOTO_TYPES.split(',').includes(file.type)) {
      return 'Tipo di file non accettato: usa una foto (JPEG, PNG, WEBP) o un PDF.';
    }
    if (now.some(isDocument)) {
      return 'C’è già il file della fattura: toglilo, se vuoi usare le foto.';
    }
    return now.length >= MAX_PHOTOS ? `Al massimo ${MAX_PHOTOS} foto per una fattura.` : null;
  };
  const add = (chosen: File[]) => {
    upload.reset();
    const next = [...files];
    let wrong: string | null = null;
    for (const file of chosen) {
      const why = refusal(file, next);
      if (why) wrong = why;
      else next.push(file);
    }
    setProblem(wrong);
    setFiles(next);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const wrong = files.length === 0 ? 'Scegli prima il PDF o le foto della fattura.' : null;
    setProblem(wrong);
    if (!wrong) upload.mutate();
  };
  const recent = [...(latest.data?.invoices ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);
  return (
    <form className="entry-form" noValidate aria-busy={upload.isPending} onSubmit={submit}>
      <LeaveGuard when={files.length > 0} done={done} />
      <p className="documenti__subtitle">
        Il PDF{xml ? ' o l’XML' : ''} della fattura, oppure le foto delle sue pagine, una dopo
        l’altra.
      </p>
      <FilePicker
        busy={upload.isPending}
        types={`${PHOTO_TYPES},application/pdf${xml ? `,${XML_ACCEPT}` : ''}`}
        photo={files.length > 0 ? 'Fotografa un’altra pagina' : 'Fotografa una pagina'}
        file={`Scegli foto o PDF${xml ? ' o XML' : ''}`}
        multiple
        onFiles={add}
      />
      <fieldset disabled={upload.isPending}>
        {files.length > 0 && (
          <ul className="documenti-list module__rows" aria-label="File scelti">
            {files.map((f, i) => (
              <li key={i} className="documenti-card module__row">
                <span className="module__row-body module__wrap">
                  {isDocument(f) ? f.name : `Pagina ${i + 1}: ${f.name}`}
                </span>
                <button
                  type="button"
                  className="documenti-back"
                  aria-label={`Togli ${isDocument(f) ? f.name : `la pagina ${i + 1}`}`}
                  onClick={() => {
                    setProblem(null);
                    setFiles((now) => now.filter((_, n) => n !== i));
                  }}
                >
                  Togli
                </button>
              </li>
            ))}
          </ul>
        )}
        {problem ? (
          <Problem>{problem}</Problem>
        ) : (
          upload.isError &&
          (uncertain(upload.error) ? (
            <Uncertain
              key={upload.submittedAt}
              message="Non so se la fattura è arrivata: guarda le ultime caricate prima di mandarla di nuovo."
              query={latest}
            >
              <ul className="entry-form__latest" aria-label="Ultime fatture caricate">
                {recent.map((i) => (
                  <li key={i.id}>
                    {invoiceTitle(i)}, caricata il {momentLabel(i.createdAt)}
                  </li>
                ))}
                {recent.length === 0 && <li>Nessuna.</li>}
              </ul>
            </Uncertain>
          ) : (
            <Problem>{describeExciseError(upload.error)}</Problem>
          ))
        )}
        {upload.isPending && (
          <p className="documenti-note" role="status">
            Invio e lettura della fattura: tieni aperta l’app…
          </p>
        )}
        <button type="submit" className="documenti-open">
          {upload.isPending ? 'Lettura in corso…' : 'Carica'}
        </button>
      </fieldset>
    </form>
  );
}

/** Una fattura: i controlli, e la convalida se non c'è nulla da risolvere. */
export function ExciseInvoicePage({ module, id }: ModulePageProps) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = useKey();
  const location = useLocation();
  const uploaded = (location.state as { uploaded?: boolean } | null)?.uploaded === true;
  const canManage = useToReview().data?.canManage ?? false;
  const detail = useQuery({
    queryKey: [...key, 'invoice', id],
    queryFn: () => api<InvoiceDetail>(`/excise/invoices/${id}`),
  });
  const validate = useSend({
    mutationFn: () => api<InvoiceDetail>(`/excise/invoices/${id}/validate`, { method: 'POST' }),
    // Anche dopo un esito incerto: la pagina mostra lo stato vero.
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const inv = detail.data;
  return (
    <ModuleFrame module={module} title={inv ? invoiceTitle(inv) : 'Fattura'} backTo={PATH}>
      {detail.isPending && <p className="documenti__status">Caricamento…</p>}
      {detail.isError && !inv && (
        <LoadProblem
          error={detail.error}
          describe={describeExciseError}
          onRetry={() => void detail.refetch()}
        />
      )}
      {inv && (
        <>
          {validate.isSuccess ? (
            <Notice>Fattura validata: ora conta nel rimborso.</Notice>
          ) : (
            uploaded && (
              <Notice>
                {inv.state === 'VALIDATED'
                  ? 'Fattura caricata: è in ordine e conta subito.'
                  : 'Fattura caricata: è da rivedere.'}
              </Notice>
            )
          )}
          <section className="documenti-panel" aria-label="Dati della fattura">
            <p className="documenti-panel__title module__wrap">
              {inv.supplier ?? 'Fornitore non nel catalogo'}
            </p>
            <p className="documenti-panel__meta">
              Gasolio {numberLabel(inv.dieselLiters)} litri · {inv.stateLabel}
            </p>
          </section>
          <Section
            title="Controlli"
            empty={inv.issues.length === 0 && 'Tutti i controlli sono passati.'}
          >
            {inv.issues.length > 0 && (
              <ul className="entry-form__latest documenti-note" aria-label="Controlli">
                {inv.issues.map((i, n) => (
                  <li key={`${i.code}-${n}`}>
                    {i.severity === 'BLOCKING' && !i.accepted ? 'Da risolvere: ' : 'Avviso: '}
                    {i.message}
                  </li>
                ))}
              </ul>
            )}
            {inv.blocking > 0 && (
              <p className="documenti-note">
                Le righe si correggono nella dashboard, accanto alla fattura.
              </p>
            )}
          </Section>
          {validate.isError && (
            <Problem>
              {uncertain(validate.error)
                ? 'Non so se la convalida è arrivata: guarda lo stato della fattura qui sopra.'
                : describeExciseError(validate.error)}
            </Problem>
          )}
          {canManage && inv.state === 'TO_REVIEW' && inv.blocking === 0 && (
            <button
              type="button"
              className="documenti-open"
              disabled={validate.isPending}
              onClick={() => validate.mutate()}
            >
              {validate.isPending ? 'Convalida…' : 'Valida la fattura'}
            </button>
          )}
          {inv.format === 'XML' && inv.documentId && <InvoiceText id={id} />}
        </>
      )}
    </ModuleFrame>
  );
}

/** Una fattura elettronica come testo scritto dal server: l'XML non si apre mai sul telefono. */
function InvoiceText({ id }: { id: string }) {
  const { api } = useSession();
  const key = useKey();
  const [open, setOpen] = useState(false);
  const text = useQuery({
    queryKey: [...key, 'invoice', id, 'text'],
    queryFn: () => api<InvoiceTextView>(`/excise/invoices/${id}/text`),
    enabled: open,
  });
  return (
    <>
      <button
        type="button"
        className="documenti-back"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Nascondi la fattura' : 'Leggi la fattura'}
      </button>
      {open && (
        <Section title="Testo della fattura" query={text} describe={describeExciseError}>
          {text.data && (
            <>
              <p className="documenti-note">
                Scritto da SinfonIA con i dati del file elettronico.
                {text.data.signed ? ' La firma digitale del file non è stata verificata.' : ''}
              </p>
              <pre className="module__text" tabIndex={0}>
                {text.data.lines.join('\n')}
              </pre>
            </>
          )}
        </Section>
      )}
    </>
  );
}
