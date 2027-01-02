import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

import { describeCallError } from '../api/calls';
import {
  CHECK_RESULT_LABELS,
  money,
  PAYMENT_METHOD_LABELS,
  type CheckResult,
  type Expense,
  type Expenses,
  type PaymentMethod,
  type ReportCheck,
  type ReportExport,
} from '../api/grant-applications';
import { italianDate } from '../api/land';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import type { ArchiveDocument } from '../api/documents';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase 7A-2b (AGR-11): the expenses of an application with their checks, the summary by category,
 * and the reporting dossier (PDF, documents and manifest in a ZIP, with their SHA-256).
 * The checks are an aid: they never block, and they are not a decision of the authority.
 */

const when = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeCallError(error)}
    </p>
  );
}

function resultBadge(result: CheckResult) {
  return (
    <span className={`badge ${result === 'OK' ? '' : 'warn'}`}>{CHECK_RESULT_LABELS[result]}</span>
  );
}

function DocLink({ doc }: { doc: Expense['invoiceDocument'] }) {
  if (!doc) return null;
  return doc.id ? <Link to={`/archivio/${doc.id}`}>{doc.title}</Link> : <em>{doc.title}</em>;
}

/** «1.234,56» or «1234.56» → «1234.56»; the amount stays text. */
const amountText = (value: string) => {
  const v = value.trim();
  return v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v;
};
const euroInput = (value: string) => value.replace('.', ',');

type Draft = {
  expenseDate: string;
  supplier: string;
  supplierVat: string;
  invoiceNumber: string;
  description: string;
  categoryKey: string;
  amount: string;
  vatAmount: string;
  paidOn: string;
  paymentMethod: string;
  invoiceDocumentId: string;
  paymentDocumentId: string;
  odooRef: string;
};

const emptyDraft: Draft = {
  expenseDate: '',
  supplier: '',
  supplierVat: '',
  invoiceNumber: '',
  description: '',
  categoryKey: '',
  amount: '',
  vatAmount: '',
  paidOn: '',
  paymentMethod: '',
  invoiceDocumentId: '',
  paymentDocumentId: '',
  odooRef: '',
};

const draftOf = (e: Expense): Draft => ({
  expenseDate: e.expenseDate,
  supplier: e.supplier,
  supplierVat: e.supplierVat ?? '',
  invoiceNumber: e.invoiceNumber ?? '',
  description: e.description,
  categoryKey: e.categoryKey ?? '',
  amount: euroInput(e.amount),
  vatAmount: euroInput(e.vatAmount),
  paidOn: e.paidOn ?? '',
  paymentMethod: e.paymentMethod ?? '',
  invoiceDocumentId: e.invoiceDocument?.id ?? '',
  paymentDocumentId: e.paymentDocument?.id ?? '',
  odooRef: e.odooRef ?? '',
});

function bodyOf(d: Draft, e: Expense | null) {
  // A reserved document the person cannot see is kept as it is (not sent).
  const doc = (value: string, kept: Expense['invoiceDocument'] | undefined) =>
    kept && kept.id === null ? undefined : value || null;
  return {
    expenseDate: d.expenseDate,
    supplier: d.supplier,
    supplierVat: d.supplierVat || null,
    invoiceNumber: d.invoiceNumber || null,
    description: d.description,
    categoryKey: d.categoryKey || null,
    amount: amountText(d.amount),
    vatAmount: d.vatAmount ? amountText(d.vatAmount) : null,
    paidOn: d.paidOn || null,
    paymentMethod: (d.paymentMethod || null) as PaymentMethod | null,
    invoiceDocumentId: doc(d.invoiceDocumentId, e?.invoiceDocument),
    paymentDocumentId: doc(d.paymentDocumentId, e?.paymentDocument),
    odooRef: d.odooRef || null,
  };
}

function ExpenseForm({
  x,
  expense,
  archive,
  busy,
  onSave,
  onClose,
}: {
  x: Expenses;
  expense: Expense | null;
  archive: ArchiveDocument[] | null;
  busy: boolean;
  onSave: (body: ReturnType<typeof bodyOf>) => void;
  onClose: () => void;
}) {
  const [d, setD] = useState<Draft>(expense ? draftOf(expense) : emptyDraft);
  const set = (k: keyof Draft) => (ev: { target: { value: string } }) =>
    setD({ ...d, [k]: ev.target.value });
  const docSelect = (k: 'invoiceDocumentId' | 'paymentDocumentId', label: string) => {
    const kept = expense?.[k === 'invoiceDocumentId' ? 'invoiceDocument' : 'paymentDocument'];
    if (kept && kept.id === null) {
      return <p className="muted">{label}: documento riservato (resta collegato)</p>;
    }
    if (archive === null) {
      return (
        <p className="muted">La delega non comprende l’archivio dei documenti dell’azienda.</p>
      );
    }
    return (
      <label>
        {label}
        <select value={d[k]} onChange={set(k)}>
          <option value="">— scegli dall’archivio —</option>
          {archive.map((doc) => (
            <option key={doc.id} value={doc.id}>
              {doc.title}
            </option>
          ))}
        </select>
      </label>
    );
  };
  return (
    <form
      className="card"
      aria-label={expense ? 'Modifica la spesa' : 'Nuova spesa'}
      onSubmit={(ev) => {
        ev.preventDefault();
        onSave(bodyOf(d, expense));
      }}
    >
      <h3>{expense ? 'Modifica la spesa' : 'Nuova spesa'}</h3>
      <label>
        Data della fattura
        <input type="date" value={d.expenseDate} onChange={set('expenseDate')} required />
      </label>
      <label>
        Fornitore
        <input value={d.supplier} onChange={set('supplier')} maxLength={200} required />
      </label>
      <label>
        Partita IVA del fornitore (facoltativa)
        <input value={d.supplierVat} onChange={set('supplierVat')} maxLength={30} />
      </label>
      <label>
        Numero di fattura
        <input value={d.invoiceNumber} onChange={set('invoiceNumber')} maxLength={60} />
      </label>
      <label>
        Descrizione
        <input value={d.description} onChange={set('description')} maxLength={500} required />
      </label>
      {x.categories.length > 0 && (
        <label>
          Spesa ammissibile
          <select value={d.categoryKey} onChange={set('categoryKey')} required>
            <option value="">— scegli —</option>
            {x.categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Imponibile (€)
        <input
          value={d.amount}
          onChange={set('amount')}
          inputMode="decimal"
          placeholder="1.000,00"
          required
        />
      </label>
      <label>
        IVA (€)
        <input
          value={d.vatAmount}
          onChange={set('vatAmount')}
          inputMode="decimal"
          placeholder="0,00"
        />
      </label>
      <label>
        Data del pagamento
        <input type="date" value={d.paidOn} onChange={set('paidOn')} />
      </label>
      <label>
        Modo di pagamento
        <select value={d.paymentMethod} onChange={set('paymentMethod')}>
          <option value="">— non registrato —</option>
          {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map((m) => (
            <option key={m} value={m}>
              {PAYMENT_METHOD_LABELS[m]}
            </option>
          ))}
        </select>
      </label>
      {docSelect('invoiceDocumentId', 'Fattura')}
      {docSelect('paymentDocumentId', 'Prova del pagamento')}
      <label>
        Riferimento Odoo (facoltativo)
        <input value={d.odooRef} onChange={set('odooRef')} maxLength={100} />
      </label>
      <div className="actions">
        <button type="submit" disabled={busy}>
          {expense ? 'Salva la spesa' : 'Registra la spesa'}
        </button>
        <button type="button" className="secondary" onClick={onClose}>
          Annulla
        </button>
      </div>
    </form>
  );
}

function ExpenseItem({
  e,
  canWrite,
  busy,
  onEdit,
  onCancel,
  onVerify,
}: {
  e: Expense;
  canWrite: boolean;
  busy: boolean;
  onEdit: () => void;
  onCancel: (reason: string) => void;
  onVerify: (verified: boolean, note: string | null) => void;
}) {
  const [mode, setMode] = useState<'none' | 'cancel' | 'verify'>('none');
  const [text, setText] = useState('');
  const flagged = e.checks.filter((c) => c.result !== 'OK');
  return (
    <li className="card">
      <p>
        <strong>
          {italianDate(e.expenseDate)} · {e.supplier}
          {e.invoiceNumber && ` · fattura ${e.invoiceNumber}`}
        </strong>{' '}
        {e.cancelled ? (
          <span className="badge warn">annullata</span>
        ) : (
          e.outcome && resultBadge(e.outcome)
        )}
        {e.verified && <span className="badge">verificata</span>}
      </p>
      <p>
        {e.description}
        {e.categoryLabel && ` · ${e.categoryLabel}`} · imponibile {money(e.amount)}, IVA{' '}
        {money(e.vatAmount)} · ammissibile {money(e.eligible)}
      </p>
      <p className="muted">
        {e.paidOn
          ? `Pagata il ${italianDate(e.paidOn)}${e.paymentMethodLabel ? ` · ${e.paymentMethodLabel}` : ''}`
          : 'Pagamento non registrato'}
        {e.invoiceDocument && (
          <>
            {' · fattura: '}
            <DocLink doc={e.invoiceDocument} />
          </>
        )}
        {e.paymentDocument && (
          <>
            {' · pagamento: '}
            <DocLink doc={e.paymentDocument} />
          </>
        )}
        {e.odooRef && ` · Odoo ${e.odooRef}`}
      </p>
      {e.cancelled && (
        <p className="muted">
          Annullata il {when(e.cancelled.at)}
          {e.cancelled.by && ` da ${e.cancelled.by}`}: {e.cancelled.reason}
        </p>
      )}
      {flagged.length > 0 && (
        <ul aria-label="Controlli">
          {flagged.map((c) => (
            <li key={c.code}>
              {resultBadge(c.result)} {c.label}: {c.reason}
            </li>
          ))}
        </ul>
      )}
      {e.verified && (
        <p className="muted">
          Verificata il {when(e.verified.at)}
          {e.verified.by && ` da ${e.verified.by}`}
          {e.verified.note && `: ${e.verified.note}`}
        </p>
      )}
      {canWrite && !e.cancelled && mode === 'none' && (
        <span className="actions">
          <button type="button" className="secondary" disabled={busy} onClick={onEdit}>
            Modifica
          </button>
          {e.verified ? (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => onVerify(false, null)}
            >
              Togli «verificata»
            </button>
          ) : (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setMode('verify')}
            >
              Segna come verificata
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => setMode('cancel')}
          >
            Annulla la spesa
          </button>
        </span>
      )}
      {mode !== 'none' && (
        <form
          aria-label={mode === 'cancel' ? 'Annulla la spesa' : 'Segna come verificata'}
          onSubmit={(ev) => {
            ev.preventDefault();
            if (mode === 'cancel') onCancel(text);
            else onVerify(true, text || null);
            setMode('none');
            setText('');
          }}
        >
          <label>
            {mode === 'cancel'
              ? 'Perché la annulli (resta visibile, con il motivo)'
              : 'Nota (facoltativa): cosa hai controllato'}
            <input
              value={text}
              onChange={(ev) => setText(ev.target.value)}
              maxLength={mode === 'cancel' ? 500 : 1000}
              minLength={mode === 'cancel' ? 3 : undefined}
              required={mode === 'cancel'}
            />
          </label>
          <span className="actions">
            <button type="submit" disabled={busy}>
              {mode === 'cancel' ? 'Annulla la spesa' : 'Segna come verificata'}
            </button>
            <button type="button" className="secondary" onClick={() => setMode('none')}>
              Lascia stare
            </button>
          </span>
        </form>
      )}
    </li>
  );
}

function Summary({ x }: { x: Expenses }) {
  const s = x.summary;
  return (
    <>
      <table aria-label="Riepilogo per voce">
        <thead>
          <tr>
            <th>Voce</th>
            <th>Budget</th>
            <th>Ammissibile</th>
            <th>Differenza</th>
            <th>%</th>
          </tr>
        </thead>
        <tbody>
          {s.categories.map((c) => (
            <tr key={c.key ?? '-'}>
              <td>{c.label}</td>
              <td>{money(c.budget)}</td>
              <td>{money(c.eligible)}</td>
              <td>{money(c.difference)}</td>
              <td>{c.percent === null ? '' : `${c.percent}%`}</td>
            </tr>
          ))}
          <tr>
            <th>Totale</th>
            <th>{money(s.budget)}</th>
            <th>{money(s.eligible)}</th>
            <th />
            <th>{s.percent === null ? '' : `${s.percent}%`}</th>
          </tr>
        </tbody>
      </table>
      <p>
        Imponibile {money(s.amount)} · IVA {money(s.vat)}{' '}
        {x.vatEligible ? '(ammessa)' : '(esclusa)'}
        {s.estimatedGrant !== null && (
          <>
            {' · '}
            <strong>Contributo stimato sulle spese: {money(s.estimatedGrant)}</strong>: è una stima,
            non l’importo che liquiderà l’ente.
          </>
        )}
      </p>
      <p className="muted">
        Controlli: {s.counts.OK} ok · {s.counts.WARNING} attenzione · {s.counts.TO_VERIFY} da
        verificare. Sono un aiuto e non bloccano nulla.
      </p>
    </>
  );
}

export function ApplicationExpenses({
  apiBase,
  applicationId,
  canWrite,
  archive,
  onChanged,
}: {
  apiBase: string;
  applicationId: string;
  canWrite: boolean;
  archive: ArchiveDocument[] | null;
  onChanged: () => Promise<unknown>;
}) {
  const { api } = useSession();
  const queryClient = useQueryClient();
  const key = ['grant-expenses', apiBase, applicationId];
  const base = `${apiBase}/${applicationId}/expenses`;
  const expenses = useQuery({ queryKey: key, queryFn: () => api<Expenses>(base), retry: false });
  const [editing, setEditing] = useState<Expense | 'new' | null>(null);
  const act = useMutation({
    mutationFn: (x: { path: string; method: 'POST' | 'PUT'; body: unknown }) =>
      api<Expenses>(`${base}${x.path}`, { method: x.method, body: x.body }),
    onSuccess: async (data) => {
      queryClient.setQueryData(key, data);
      setEditing(null);
      await onChanged();
    },
  });
  const x = expenses.data;
  const write = canWrite && Boolean(x?.editable);
  return (
    <section aria-label="Spese e controlli">
      <h2>Spese e controlli</h2>
      {expenses.isError && <Problem error={expenses.error} />}
      {x && (
        <>
          <p className="muted">
            {x.eligibleFrom || x.eligibleTo
              ? `Periodo ammissibile: ${x.eligibleFrom ? `dal ${italianDate(x.eligibleFrom)}` : ''} ${
                  x.eligibleTo ? `al ${italianDate(x.eligibleTo)}` : ''
                }`.trim()
              : 'Il periodo delle spese ammissibili non è scritto: scrivilo nei dati della domanda, dal documento di ammissione.'}
            {!x.editable &&
              ' · Le spese si registrano dalla presentazione fino alla rendicontazione.'}
          </p>
          <Summary x={x} />
          {act.isError && <Problem error={act.error} />}
          {write && editing === null && (
            <span className="actions">
              <button type="button" onClick={() => setEditing('new')}>
                Registra una spesa
              </button>
            </span>
          )}
          {write && editing !== null && (
            <ExpenseForm
              key={editing === 'new' ? 'new' : editing.id}
              x={x}
              expense={editing === 'new' ? null : editing}
              archive={archive}
              busy={act.isPending}
              onClose={() => setEditing(null)}
              onSave={(body) =>
                editing === 'new'
                  ? act.mutate({ path: '', method: 'POST', body })
                  : act.mutate({ path: `/${editing.id}`, method: 'PUT', body })
              }
            />
          )}
          {x.expenses.length === 0 ? (
            <p className="muted">Nessuna spesa registrata.</p>
          ) : (
            <ul className="list cards" aria-label="Spese">
              {x.expenses.map((e) => (
                <ExpenseItem
                  key={e.id}
                  e={e}
                  canWrite={write}
                  busy={act.isPending}
                  onEdit={() => setEditing(e)}
                  onCancel={(reason) =>
                    act.mutate({ path: `/${e.id}/cancel`, method: 'POST', body: { reason } })
                  }
                  onVerify={(verified, note) =>
                    act.mutate({
                      path: `/${e.id}/verify`,
                      method: 'POST',
                      body: { verified, note },
                    })
                  }
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

export function ReportDossier({
  apiBase,
  applicationId,
  canExport,
  draft,
  onChanged,
}: {
  apiBase: string;
  applicationId: string;
  canExport: boolean;
  draft: boolean;
  onChanged: () => Promise<unknown>;
}) {
  const { api, download } = useSession();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const key = ['grant-report', apiBase, applicationId];
  const base = `${apiBase}/${applicationId}`;
  const list = useQuery({
    queryKey: key,
    queryFn: () => api<ReportExport[]>(`${base}/report-dossiers`),
    retry: false,
  });
  const make = useMutation({
    mutationFn: () => download(`${base}/report-dossier`),
    onSuccess: async ({ blob, fileName }) => {
      saveBlob(blob, fileName);
      await queryClient.invalidateQueries({ queryKey: key });
      await onChanged();
    },
  });
  const verify = useMutation({
    mutationFn: (chosen: File) => {
      const form = new FormData();
      form.append('file', chosen);
      return api<ReportCheck>(`${base}/report-dossiers/verify`, { method: 'POST', form });
    },
  });
  return (
    <section aria-label="Dossier di rendicontazione">
      <h2>Dossier di rendicontazione</h2>
      <p className="muted">
        Uno ZIP con il PDF (bando e sua impronta, domanda, cronologia, budget presentato, spese,
        riepilogo, controlli), i documenti citati e un indice con l’impronta SHA-256 di ogni file.
        {draft && ' Finché la domanda non è rendicontata, il dossier è una bozza.'} SinfonIA non
        invia la rendicontazione: il dossier serve a prepararla e a conservarla.
      </p>
      {canExport && (
        <span className="actions">
          <button type="button" disabled={make.isPending} onClick={() => make.mutate()}>
            {make.isPending
              ? 'Preparo il dossier…'
              : draft
                ? 'Scarica la bozza del dossier (ZIP)'
                : 'Scarica il dossier (ZIP)'}
          </button>
        </span>
      )}
      {make.isError && <Problem error={make.error} />}
      {list.isError && <Problem error={list.error} />}
      {list.data && list.data.length > 0 && (
        <ul className="plain" aria-label="Dossier scaricati">
          {list.data.map((d) => (
            <li key={d.id}>
              {when(d.createdAt)}
              {d.by ? ` · ${d.by}` : ''} · {d.fileName}
              {d.draft && ' (bozza)'}
              <br />
              <code className="muted">SHA-256 {d.sha256}</code>
            </li>
          ))}
        </ul>
      )}
      {list.data && list.data.length === 0 && (
        <p className="muted">Nessun dossier scaricato ancora.</p>
      )}
      <span className="actions">
        <label htmlFor="grant-report-file">Verifica un file</label>
        <input
          id="grant-report-file"
          type="file"
          accept="application/pdf,application/zip,.zip"
          onChange={(ev) => {
            setFile(ev.target.files?.[0] ?? null);
            verify.reset();
          }}
        />
        <button
          type="button"
          className="secondary"
          disabled={!file || verify.isPending}
          onClick={() => file && verify.mutate(file)}
        >
          Verifica
        </button>
      </span>
      {verify.isError && <Problem error={verify.error} />}
      {verify.data && (
        <p role="status">
          {verify.data.match
            ? `È il file «${verify.data.match.fileName}» del ${when(verify.data.match.createdAt)}, senza modifiche.`
            : 'Non è uno dei dossier di questa domanda, oppure è stato modificato.'}
        </p>
      )}
    </section>
  );
}
