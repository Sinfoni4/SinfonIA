import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';

import {
  dayLabel,
  describeExciseError,
  LINE_PRODUCT_LABELS,
  numberLabel,
  quarterLabel,
  XML_ACCEPT,
  type CheckIssue,
  type InvoiceDetail,
  type InvoiceLine,
  type InvoiceList,
  type InvoiceState,
  type LineProduct,
} from '../api/excise';
import { saveBlob } from '../api/sector';
import { InvoiceText } from '../components/InvoiceText';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase ART-A2a (ART-32): the fuel invoices of a company. The PDF exported by Argo is uploaded and
 * read by the server; an invoice whose checks pass counts at once, the others wait here for a
 * person: the problems first, then the lines to fix, a check to let pass with its reason, validate
 * or discard. The same tab opens for an association through a delegation (UPDATE to change).
 */

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeExciseError(error)}
    </p>
  );
}

const STATE_FILTERS: Array<[InvoiceState | '', string]> = [
  ['', 'Tutte'],
  ['TO_REVIEW', 'Da rivedere'],
  ['VALIDATED', 'Validate'],
  ['DISCARDED', 'Scartate'],
];

export function InvoicesTab({
  base,
  canManage,
  openId,
  onOpen,
}: {
  base: string;
  canManage: boolean;
  /** The invoice open in the review, when the page keeps it (opened from the refund). */
  openId?: string | null;
  onOpen?: (id: string | null) => void;
}) {
  const { api } = useSession();
  const [state, setState] = useState<InvoiceState | ''>('');
  const [ownOpen, setOwnOpen] = useState<string | null>(null);
  const open = openId === undefined ? ownOpen : openId;
  const setOpen = onOpen ?? setOwnOpen;
  const list = useQuery({
    queryKey: ['excise', base, 'invoices', state],
    queryFn: () => api<InvoiceList>(`${base}/invoices${state ? `?state=${state}` : ''}`),
  });
  if (open) {
    return (
      <InvoiceReview
        base={base}
        id={open}
        canManage={canManage && (list.data?.canManage ?? true)}
        onClose={() => setOpen(null)}
        onOpen={setOpen}
      />
    );
  }
  const data = list.data;
  const manage = canManage && (data?.canManage ?? false);
  return (
    <>
      {list.isError && <Problem error={list.error} />}
      {data && manage && (
        <UploadInvoices
          base={base}
          onOpen={setOpen}
          cloudOcr={data.cloudOcr}
          xml={data.xml ?? false}
        />
      )}
      <div className="actions" role="group" aria-label="Filtra le fatture">
        {STATE_FILTERS.map(([value, label]) => (
          <button
            key={value || 'all'}
            type="button"
            className={state === value ? undefined : 'secondary'}
            aria-pressed={state === value}
            onClick={() => setState(value)}
          >
            {label}
            {value && data ? ` (${data.counts[value]})` : ''}
          </button>
        ))}
      </div>
      {!data && !list.isError && <p className="muted">Carico…</p>}
      {data && data.invoices.length === 0 && <p className="muted">Nessuna fattura.</p>}
      {data && data.invoices.length > 0 && (
        <table aria-label="Fatture">
          <thead>
            <tr>
              <th>Fattura</th>
              <th>Fornitore</th>
              <th>Gasolio (litri)</th>
              <th>Stato</th>
              <th>Letta con</th>
            </tr>
          </thead>
          <tbody>
            {data.invoices.map((inv) => (
              <tr key={inv.id}>
                <td data-label="Fattura">
                  <button type="button" className="link" onClick={() => setOpen(inv.id)}>
                    {inv.kind === 'CREDIT_NOTE' ? 'Nota di credito' : 'Fattura'}{' '}
                    {inv.number ? `n. ${inv.number}` : '(numero da scrivere)'}
                    {inv.issueDate ? ` del ${dayLabel(inv.issueDate)}` : ''}
                  </button>
                </td>
                <td data-label="Fornitore">{inv.supplier ?? 'Non nel catalogo'}</td>
                <td data-label="Gasolio (litri)">{numberLabel(inv.dieselLiters)}</td>
                <td data-label="Stato">
                  {inv.stateLabel}
                  {inv.blocking > 0 ? ` · ${inv.blocking} da risolvere` : ''}
                  {inv.warnings > 0 ? ` · ${inv.warnings} avvisi` : ''}
                </td>
                <td data-label="Letta con">
                  {inv.readByLabel}
                  {inv.viaDelegation ? ' · caricata dall’associazione' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function UploadInvoices({
  base,
  onOpen,
  cloudOcr,
  xml,
}: {
  base: string;
  onOpen: (id: string) => void;
  cloudOcr: InvoiceList['cloudOcr'];
  xml: boolean;
}) {
  const { api } = useSession();
  const qc = useQueryClient();
  const [files, setFiles] = useState<File[]>([]);
  const [inputKey, setInputKey] = useState(0);
  const [progress, setProgress] = useState<string | null>(null);
  const [results, setResults] = useState<Array<{ name: string; text: string; id?: string }>>([]);
  const upload = useMutation({
    mutationFn: async () => {
      const done: Array<{ name: string; text: string; id?: string }> = [];
      for (const [i, file] of files.entries()) {
        setProgress(`Leggo la fattura ${i + 1} di ${files.length}: ${file.name}…`);
        const form = new FormData();
        form.append('file', file);
        try {
          const inv = await api<InvoiceDetail>(`${base}/invoices`, { method: 'POST', form });
          done.push({
            name: file.name,
            id: inv.id,
            text:
              (inv.state === 'VALIDATED'
                ? `validata: ${numberLabel(inv.dieselLiters)} litri di gasolio`
                : inv.blocking === 0
                  ? 'nessun controllo da risolvere: aprila e validala'
                  : `da rivedere: ${inv.blocking} ${inv.blocking === 1 ? 'controllo' : 'controlli'} da risolvere`) +
              ((inv.sameFile ?? []).length > 0
                ? ` · il file contiene ${(inv.sameFile ?? []).length + 1} fatture, le trovi nell'elenco`
                : ''),
          });
        } catch (err: unknown) {
          done.push({ name: file.name, text: describeExciseError(err) });
        }
      }
      return done;
    },
    onSuccess: async (done) => {
      setResults(done);
      setFiles([]);
      setInputKey((k) => k + 1);
      await qc.invalidateQueries({ queryKey: ['excise'] });
    },
    onSettled: () => setProgress(null),
  });
  const settings = useMutation({
    mutationFn: (on: boolean) => api(`${base}/settings`, { method: 'PUT', body: { cloudOcr: on } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['excise'] }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (files.length > 0) upload.mutate();
  };
  return (
    <form className="card" aria-label="Carica le fatture" onSubmit={submit}>
      <h2>Carica le fatture</h2>
      <p className="muted">
        Il PDF esportato da Argo, una o più fatture. Un PDF con il testo si legge sul server; una
        scansione si legge con l’OCR. Se i controlli passano la fattura conta subito, altrimenti
        resta qui da rivedere.
        {xml &&
          ' La fattura elettronica (.xml o .xml.p7m) si legge dai suoi dati, senza OCR, e per ora resta sempre da rivedere.'}
      </p>
      <label htmlFor="invoice-files">{xml ? 'PDF o XML delle fatture' : 'PDF delle fatture'}</label>
      <input
        key={inputKey}
        id="invoice-files"
        type="file"
        accept={`application/pdf,.pdf${xml ? `,${XML_ACCEPT}` : ''}`}
        multiple
        onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
      />
      {cloudOcr.available && (
        <label className="check">
          <input
            type="checkbox"
            checked={cloudOcr.on}
            disabled={settings.isPending}
            onChange={(e) => settings.mutate(e.target.checked)}
          />{' '}
          Leggi le scansioni con Mistral OCR (servizio esterno, server in UE). Spento: si leggono
          sul server, con più correzioni a mano.
        </label>
      )}
      <div className="actions">
        <button type="submit" disabled={files.length === 0 || upload.isPending}>
          {files.length > 1 ? `Carica ${files.length} fatture` : 'Carica la fattura'}
        </button>
      </div>
      {progress && (
        <p className="muted" role="status">
          {progress}
        </p>
      )}
      {settings.isError && <Problem error={settings.error} />}
      {results.length > 0 && (
        <ul aria-label="Esito del caricamento">
          {results.map((r) => (
            <li key={r.name}>
              {r.id ? (
                <button type="button" className="link" onClick={() => onOpen(r.id!)}>
                  {r.name}
                </button>
              ) : (
                r.name
              )}
              : {r.text}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

// --- review ----------------------------------------------------------------------------------------

function InvoiceReview({
  base,
  id,
  canManage,
  onClose,
  onOpen,
}: {
  base: string;
  id: string;
  canManage: boolean;
  onClose: () => void;
  /** SPE F3b: another invoice of the same file. */
  onOpen?: (id: string) => void;
}) {
  const { api, download } = useSession();
  const qc = useQueryClient();
  const key = ['excise', base, 'invoice', id];
  const detail = useQuery({
    queryKey: key,
    queryFn: () => api<InvoiceDetail>(`${base}/invoices/${id}`),
  });
  const [error, setError] = useState<unknown>(null);
  const [discarding, setDiscarding] = useState(false);
  const [reason, setReason] = useState('');
  const act = useMutation({
    mutationFn: ({
      path,
      method = 'POST',
      body,
    }: {
      path: string;
      method?: 'POST' | 'PUT';
      body?: unknown;
    }) =>
      api<InvoiceDetail>(`${base}/invoices/${id}${path}`, {
        method,
        ...(body === undefined ? {} : { body }),
      }),
    onMutate: () => setError(null),
    onSuccess: async (inv) => {
      qc.setQueryData(key, inv);
      setDiscarding(false);
      setReason('');
      await qc.invalidateQueries({ queryKey: ['excise', base, 'invoices'] });
    },
    onError: (err) => setError(err),
  });
  const saveFile = async (name: string) => {
    setError(null);
    try {
      const { blob } = await download(`${base}/invoices/${id}/file`);
      saveBlob(blob, name);
    } catch (err: unknown) {
      setError(err);
    }
  };
  const openPdf = async () => {
    setError(null);
    try {
      const { blob } = await download(`${base}/invoices/${id}/file`);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err: unknown) {
      setError(err);
    }
  };
  const inv = detail.data;
  const editable = canManage && inv?.state === 'TO_REVIEW';
  // ART-A4b: the PDF beside the lines, in the viewer of the browser; a line jumps to its page.
  const [showPdf, setShowPdf] = useState(true);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfFailed, setPdfFailed] = useState(false);
  const [page, setPage] = useState(1);
  const isXml = inv?.format === 'XML';
  const documentId = isXml ? null : (inv?.documentId ?? null);
  useEffect(() => {
    if (!documentId || !showPdf || typeof URL.createObjectURL !== 'function') return;
    let url: string | null = null;
    let stale = false;
    download(`${base}/invoices/${id}/file`)
      .then(({ blob }) => {
        if (stale) return;
        url = URL.createObjectURL(blob);
        setPdfUrl(url);
      })
      .catch(() => {
        if (!stale) setPdfFailed(true);
      });
    return () => {
      stale = true;
      if (url) URL.revokeObjectURL(url);
      setPdfUrl(null);
    };
  }, [base, id, documentId, showPdf, download]);
  const textBeside = showPdf && isXml && Boolean(inv?.documentId);
  const beside = showPdf && pdfUrl !== null;
  return (
    <>
      <p>
        <button type="button" className="link" onClick={onClose}>
          ← Tutte le fatture
        </button>
      </p>
      {detail.isError && <Problem error={detail.error} />}
      {!inv && !detail.isError && <p className="muted">Carico la fattura…</p>}
      {inv && (
        <>
          <h2>
            {inv.kind === 'CREDIT_NOTE' ? 'Nota di credito' : 'Fattura'}{' '}
            {inv.number ? `n. ${inv.number}` : ''}
            {inv.issueDate ? ` del ${dayLabel(inv.issueDate)}` : ''} — {inv.stateLabel}
          </h2>
          <p className="muted">
            {inv.supplier ?? 'Fornitore non nel catalogo'}
            {inv.supplierVat ? ` (P.IVA ${inv.supplierVat})` : ''} · letta con {inv.readByLabel} ·{' '}
            {isXml ? '' : `${inv.pages} ${inv.pages === 1 ? 'pagina' : 'pagine'} · `}gasolio{' '}
            {numberLabel(inv.dieselLiters)} litri
            {inv.discardReason ? ` · scartata: ${inv.discardReason}` : ''}
          </p>
          {(inv.sameFile ?? []).length > 0 && (
            <p className="notice" role="note">
              Lo stesso file contiene {(inv.sameFile ?? []).length + 1} fatture: questa è la{' '}
              {(inv.documentIndex ?? 0) + 1}ª. Le altre:{' '}
              {(inv.sameFile ?? []).map((o, i) => (
                <span key={o.id}>
                  {i > 0 ? ', ' : ''}
                  {onOpen ? (
                    <button type="button" className="link" onClick={() => onOpen(o.id)}>
                      {o.number ? `n. ${o.number}` : `fattura ${o.documentIndex + 1}`}
                    </button>
                  ) : o.number ? (
                    `n. ${o.number}`
                  ) : (
                    `fattura ${o.documentIndex + 1}`
                  )}
                </span>
              ))}
              .
            </p>
          )}
          {(inv.inDeclarations ?? []).map((d) => (
            <p key={d.id} className="warn" role="note">
              È nella dichiarazione approvata del {quarterLabel(d.quarter)} (versione {d.version}):
              ogni modifica richiede una nuova versione della dichiarazione.
            </p>
          ))}
          <div className="actions">
            {inv.documentId && (
              <button
                type="button"
                className="secondary"
                onClick={() => void (isXml ? saveFile(inv.fileName) : openPdf())}
              >
                {isXml ? 'Scarica il file elettronico' : 'Apri il PDF in una scheda'}
              </button>
            )}
            {inv.documentId && (
              <button type="button" className="secondary" onClick={() => setShowPdf(!showPdf)}>
                {isXml
                  ? showPdf
                    ? 'Nascondi la fattura'
                    : 'Mostra la fattura accanto'
                  : showPdf
                    ? 'Nascondi il PDF'
                    : 'Mostra il PDF accanto'}
              </button>
            )}
            {editable && (
              <button
                type="button"
                disabled={act.isPending || inv.blocking > 0}
                onClick={() => act.mutate({ path: '/validate' })}
              >
                Valida
              </button>
            )}
            {canManage && inv.state !== 'TO_REVIEW' && (
              <button
                type="button"
                className="secondary"
                disabled={act.isPending}
                onClick={() => act.mutate({ path: '/reopen' })}
              >
                {inv.state === 'VALIDATED' ? 'Riapri per correggerla' : 'Ripristina'}
              </button>
            )}
            {canManage && inv.state !== 'DISCARDED' && (
              <button
                type="button"
                className="secondary"
                onClick={() => setDiscarding(!discarding)}
              >
                Scarta…
              </button>
            )}
          </div>
          {discarding && (
            <form
              aria-label="Scarta la fattura"
              onSubmit={(e) => {
                e.preventDefault();
                act.mutate({ path: '/discard', body: { reason } });
              }}
            >
              <label htmlFor="discard-reason">Motivo dello scarto</label>
              <input
                id="discard-reason"
                value={reason}
                maxLength={300}
                onChange={(e) => setReason(e.target.value)}
              />
              <button type="submit" disabled={reason.trim().length < 3 || act.isPending}>
                Scarta la fattura
              </button>
            </form>
          )}
          {error !== null && <Problem error={error} />}
          {showPdf && pdfFailed && (
            <p className="muted">Il PDF non si apre qui: usa «Apri il PDF in una scheda».</p>
          )}
          <div className={beside || textBeside ? 'excise-split' : undefined}>
            {textBeside && <InvoiceText path={`${base}/invoices/${id}/text`} />}
            {beside && (
              <div className="excise-pdf">
                <iframe
                  key={page}
                  title={`PDF della fattura, pagina ${page}`}
                  src={`${pdfUrl}#page=${page}`}
                />
              </div>
            )}
            <div>
              <Issues inv={inv} editable={editable} act={act.mutate} />
              <HeaderForm
                key={`${inv.id}-${inv.state}`}
                inv={inv}
                editable={editable}
                act={act.mutate}
              />
              <Lines
                inv={inv}
                editable={editable}
                act={act.mutate}
                {...(beside ? { onPage: setPage } : {})}
              />
            </div>
          </div>
        </>
      )}
    </>
  );
}

type Act = (input: { path: string; method?: 'POST' | 'PUT'; body?: unknown }) => void;

function Issues({ inv, editable, act }: { inv: InvoiceDetail; editable: boolean; act: Act }) {
  const [accepting, setAccepting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  if (inv.issues.length === 0) {
    return <p className="muted">Tutti i controlli sono passati.</p>;
  }
  const sorted = [...inv.issues].sort(
    (a, b) => Number(a.severity === 'WARNING') - Number(b.severity === 'WARNING'),
  );
  const keyOf = (i: CheckIssue) => `${i.code}:${i.ref ?? ''}`;
  return (
    <section aria-label="Controlli">
      <h3>Controlli</h3>
      <ul>
        {sorted.map((i) => (
          <li key={keyOf(i)}>
            <strong>
              {i.accepted
                ? 'Lasciato passare'
                : i.severity === 'BLOCKING'
                  ? 'Da risolvere'
                  : 'Avviso'}
              :
            </strong>{' '}
            {i.message}
            {i.accepted && <> Motivo: {i.accepted.reason}.</>}
            {editable && i.acceptable && !i.accepted && accepting !== keyOf(i) && (
              <>
                {' '}
                <button type="button" className="link" onClick={() => setAccepting(keyOf(i))}>
                  Lascia passare…
                </button>
              </>
            )}
            {editable && i.accepted && (
              <>
                {' '}
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    act({ path: '/checks', body: { code: i.code, ref: i.ref, reason: null } })
                  }
                >
                  Annulla
                </button>
              </>
            )}
            {accepting === keyOf(i) && (
              <form
                aria-label="Lascia passare il controllo"
                onSubmit={(e) => {
                  e.preventDefault();
                  act({ path: '/checks', body: { code: i.code, ref: i.ref, reason } });
                  setAccepting(null);
                  setReason('');
                }}
              >
                <label htmlFor="accept-reason">Perché va bene così</label>
                <input
                  id="accept-reason"
                  value={reason}
                  maxLength={300}
                  onChange={(e) => setReason(e.target.value)}
                />
                <button type="submit" disabled={reason.trim().length < 3}>
                  Lascia passare
                </button>
                <button type="button" className="secondary" onClick={() => setAccepting(null)}>
                  Annulla
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function HeaderForm({ inv, editable, act }: { inv: InvoiceDetail; editable: boolean; act: Act }) {
  const [form, setForm] = useState({
    number: inv.number ?? '',
    issueDate: inv.issueDate ?? '',
    taxable: typed(inv.taxable),
    vat: typed(inv.vat),
    total: typed(inv.total),
    kind: inv.kind,
    creditOfId: inv.creditOf?.id ?? '',
  });
  if (!editable) {
    return (
      <dl aria-label="Dati della fattura">
        <dt>Imponibile</dt>
        <dd>{inv.taxable ? `${numberLabel(inv.taxable)} €` : '—'}</dd>
        <dt>IVA</dt>
        <dd>{inv.vat ? `${numberLabel(inv.vat)} €` : '—'}</dd>
        <dt>Totale</dt>
        <dd>{inv.total ? `${numberLabel(inv.total)} €` : '—'}</dd>
        {inv.creditOf && (
          <>
            <dt>Corregge</dt>
            <dd>
              Fattura {inv.creditOf.number ?? ''}
              {inv.creditOf.issueDate ? ` del ${dayLabel(inv.creditOf.issueDate)}` : ''}
            </dd>
          </>
        )}
      </dl>
    );
  }
  const field = (name: 'number' | 'issueDate' | 'taxable' | 'vat' | 'total', label: string) => (
    <>
      <label htmlFor={`inv-${name}`}>{label}</label>
      <input
        id={`inv-${name}`}
        type={name === 'issueDate' ? 'date' : 'text'}
        inputMode={name === 'number' || name === 'issueDate' ? undefined : 'decimal'}
        value={form[name]}
        onChange={(e) => setForm({ ...form, [name]: e.target.value })}
      />
    </>
  );
  return (
    <form
      className="card"
      aria-label="Dati della fattura"
      onSubmit={(e) => {
        e.preventDefault();
        act({
          path: '',
          method: 'PUT',
          body: {
            number: form.number.trim() || null,
            issueDate: form.issueDate || null,
            taxable: form.taxable.trim() || null,
            vat: form.vat.trim() || null,
            total: form.total.trim() || null,
            kind: form.kind,
            ...(form.kind === 'CREDIT_NOTE' ? { creditOfId: form.creditOfId || null } : {}),
          },
        });
      }}
    >
      <h3>Dati della fattura</h3>
      {field('number', 'Numero')}
      {field('issueDate', 'Data')}
      {field('taxable', 'Imponibile (€)')}
      {field('vat', 'IVA (€)')}
      {field('total', 'Totale (€)')}
      <label htmlFor="inv-kind">Documento</label>
      <select
        id="inv-kind"
        value={form.kind}
        onChange={(e) => setForm({ ...form, kind: e.target.value as InvoiceDetail['kind'] })}
      >
        <option value="INVOICE">Fattura</option>
        <option value="CREDIT_NOTE">Nota di credito</option>
      </select>
      {form.kind === 'CREDIT_NOTE' && (
        <>
          <label htmlFor="inv-credit-of">Fattura che corregge</label>
          <select
            id="inv-credit-of"
            value={form.creditOfId}
            onChange={(e) => setForm({ ...form, creditOfId: e.target.value })}
          >
            <option value="">—</option>
            {inv.creditCandidates.map((c) => (
              <option key={c.id} value={c.id}>
                n. {c.number ?? '?'}
                {c.issueDate ? ` del ${dayLabel(c.issueDate)}` : ''}
              </option>
            ))}
          </select>
        </>
      )}
      <div className="actions">
        <button type="submit">Salva i dati</button>
      </div>
    </form>
  );
}

type LineForm = {
  plate: string;
  product: LineProduct;
  refuelDate: string;
  refuelTime: string;
  liters: string;
  price: string;
  amount: string;
};

/** A decimal of the API («1.4360») as a person writes it («1,4360»): the server reads a dot
 * followed by three digits as thousands, as on the invoices. */
const typed = (value: string | null | undefined) =>
  (value ?? '').replace('-', '').replace('.', ',');

const formOf = (l?: InvoiceLine): LineForm => ({
  plate: l?.plate ?? '',
  product: l?.product ?? 'DIESEL',
  refuelDate: l?.refuelDate ?? '',
  refuelTime: l?.refuelTime ?? '',
  liters: typed(l?.liters),
  price: typed(l?.price),
  amount: typed(l?.amount),
});

const lineBody = (f: LineForm) => ({
  plate: f.plate.trim() || null,
  product: f.product,
  refuelDate: f.refuelDate || null,
  refuelTime: f.refuelTime.trim() || null,
  liters: f.liters.trim(),
  price: f.price.trim() || null,
  amount: f.amount.trim() || null,
});

function LineFields({
  form,
  setForm,
  idPrefix,
}: {
  form: LineForm;
  setForm: (f: LineForm) => void;
  idPrefix: string;
}) {
  const text = (name: keyof LineForm, label: string, type = 'text') => (
    <>
      <label htmlFor={`${idPrefix}-${name}`}>{label}</label>
      <input
        id={`${idPrefix}-${name}`}
        type={type}
        value={form[name]}
        onChange={(e) => setForm({ ...form, [name]: e.target.value })}
      />
    </>
  );
  return (
    <>
      <label htmlFor={`${idPrefix}-product`}>Prodotto</label>
      <select
        id={`${idPrefix}-product`}
        value={form.product}
        onChange={(e) => setForm({ ...form, product: e.target.value as LineProduct })}
      >
        {(Object.keys(LINE_PRODUCT_LABELS) as LineProduct[]).map((p) => (
          <option key={p} value={p}>
            {LINE_PRODUCT_LABELS[p]}
          </option>
        ))}
      </select>
      {text('plate', 'Targa')}
      {text('refuelDate', 'Data del rifornimento', 'date')}
      {text('refuelTime', 'Ora (HH:MM)')}
      {text('liters', 'Litri')}
      {text('price', 'Prezzo (€/litro)')}
      {text('amount', 'Importo (€)')}
    </>
  );
}

function Lines({
  inv,
  editable,
  act,
  onPage,
}: {
  inv: InvoiceDetail;
  editable: boolean;
  act: Act;
  /** The PDF is beside the lines: a line shows its page there. */
  onPage?: (page: number) => void;
}) {
  const [editing, setEditing] = useState<{ id: string; form: LineForm } | null>(null);
  const [excluding, setExcluding] = useState<{ id: string; reason: string } | null>(null);
  const [adding, setAdding] = useState<LineForm | null>(null);
  // The form opens above the table: bring it into view from a row far below.
  const showForm = () =>
    requestAnimationFrame(() =>
      document.getElementById('line-form')?.scrollIntoView?.({ block: 'center' }),
    );
  const flagged = new Set(
    inv.issues.filter((i) => i.lineId && !i.accepted).map((i) => i.lineId as string),
  );
  return (
    <section aria-label="Righe">
      <h3>Righe lette</h3>
      {editing && (
        <form
          className="card"
          id="line-form"
          aria-label="Correggi la riga"
          onSubmit={(e) => {
            e.preventDefault();
            act({ path: `/lines/${editing.id}`, method: 'PUT', body: lineBody(editing.form) });
            setEditing(null);
          }}
        >
          <LineFields
            form={editing.form}
            setForm={(form) => setEditing({ ...editing, form })}
            idPrefix="line-edit"
          />
          <div className="actions">
            <button type="submit">Salva la riga</button>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>
              Annulla
            </button>
          </div>
        </form>
      )}
      {excluding && (
        <form
          id="line-form"
          aria-label="Escludi la riga"
          onSubmit={(e) => {
            e.preventDefault();
            act({ path: `/lines/${excluding.id}/exclude`, body: { reason: excluding.reason } });
            setExcluding(null);
          }}
        >
          <label htmlFor="exclude-reason">Perché la riga non conta</label>
          <input
            id="exclude-reason"
            value={excluding.reason}
            maxLength={300}
            onChange={(e) => setExcluding({ ...excluding, reason: e.target.value })}
          />
          <button type="submit" disabled={excluding.reason.trim().length < 3}>
            Escludi la riga
          </button>
          <button type="button" className="secondary" onClick={() => setExcluding(null)}>
            Annulla
          </button>
        </form>
      )}
      <table aria-label="Righe della fattura">
        <thead>
          <tr>
            <th>N.</th>
            <th>Targa</th>
            <th>Prodotto</th>
            <th>Data</th>
            <th>Litri</th>
            <th>Prezzo</th>
            <th>Importo</th>
            <th>Letta da</th>
            {editable && <th>Azioni</th>}
          </tr>
        </thead>
        <tbody>
          {inv.lines.map((l) => (
            <tr key={l.id} className={flagged.has(l.id) ? 'warning' : undefined}>
              <td data-label="N.">
                {l.position}
                {flagged.has(l.id) ? ' ⚠' : ''}
              </td>
              <td data-label="Targa">{l.plate ?? '—'}</td>
              <td data-label="Prodotto">
                {l.productLabel}
                {l.excludedReason ? ` (esclusa: ${l.excludedReason})` : ''}
              </td>
              <td data-label="Data">
                {l.refuelDate ? dayLabel(l.refuelDate) : '—'}
                {l.refuelTime ? ` ${l.refuelTime}` : ''}
              </td>
              <td data-label="Litri">
                {numberLabel(l.liters)}
                {l.litersDerived ? ' (ricavati)' : ''}
              </td>
              <td data-label="Prezzo">{l.price ? numberLabel(l.price, 4) : '—'}</td>
              <td data-label="Importo">{numberLabel(l.amount)}</td>
              <td data-label="Letta da">
                <span className="muted">
                  {l.page && onPage ? (
                    <>
                      <button
                        type="button"
                        className="link"
                        aria-label={`Mostra nel PDF la pagina ${l.page} della riga ${l.position}`}
                        onClick={() => onPage(l.page ?? 1)}
                      >
                        {`p. ${l.page}`}
                      </button>
                      {': '}
                    </>
                  ) : l.page && inv.format !== 'XML' ? (
                    `p. ${l.page}: `
                  ) : (
                    ''
                  )}
                  {l.sourceText}
                  {l.edited ? ' · corretta a mano' : ''}
                </span>
              </td>
              {editable && (
                <td data-label="Azioni">
                  <span className="actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setExcluding(null);
                        setEditing({ id: l.id, form: formOf(l) });
                        showForm();
                      }}
                    >
                      Correggi
                    </button>
                    {l.excludedReason ? (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() =>
                          act({ path: `/lines/${l.id}/exclude`, body: { reason: null } })
                        }
                      >
                        Rimetti nel calcolo
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setEditing(null);
                          setExcluding({ id: l.id, reason: '' });
                          showForm();
                        }}
                      >
                        Escludi…
                      </button>
                    )}
                  </span>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {editable && !adding && (
        <button type="button" className="secondary" onClick={() => setAdding(formOf())}>
          Aggiungi una riga mancante
        </button>
      )}
      {adding && (
        <form
          className="card"
          aria-label="Aggiungi una riga"
          onSubmit={(e) => {
            e.preventDefault();
            act({ path: '/lines', body: lineBody(adding) });
            setAdding(null);
          }}
        >
          <LineFields form={adding} setForm={setAdding} idPrefix="line-add" />
          <div className="actions">
            <button type="submit" disabled={!adding.liters.trim()}>
              Aggiungi la riga
            </button>
            <button type="button" className="secondary" onClick={() => setAdding(null)}>
              Annulla
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
