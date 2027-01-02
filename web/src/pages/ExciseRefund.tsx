import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState, type FormEvent } from 'react';

import { romeDay } from '../api/delegations';
import {
  CHANNEL_OPTIONS,
  dayLabel,
  describeExciseError,
  LINE_PRODUCT_LABELS,
  MODE_OPTIONS,
  numberLabel,
  quarterLabel,
  shiftQuarter,
  type DeclarationSummary,
  type KmPlan,
  type RefundLine,
  type RefundMode,
  type RefundView,
  type SendChannel,
} from '../api/excise';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

import { useMutation } from '@/hooks/use-mutation';

/**
 * Fase ART-A2b (ART-32): the refund of the quarter, computed by the server at every opening with the
 * engine, the published rate table and the validated invoices only. Every row opens on its invoice
 * lines; the anomalies left say what to fix before the declaration. PDF and Excel files of the
 * summary: a working summary, not the declaration.
 *
 * Fase ART-A4a: the km of each quadro confirmed or corrected; the declaration approved (by an
 * administrator or a delegation with APPROVE), its versions, the sending and the outcome.
 */

const STATEMENT =
  'Dichiaro, ai sensi degli artt. 47 e 48 del DPR 445/2000 e consapevole delle sanzioni dell’art. 76 per le dichiarazioni mendaci, che i dati del riepilogo sono veritieri e che i mezzi indicati rispettano i requisiti per il rimborso.';

const timeLabel = (iso: string) =>
  new Date(iso).toLocaleString('it-IT', {
    timeZone: 'Europe/Rome',
    dateStyle: 'short',
    timeStyle: 'short',
  });
const todayInRome = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
/** A whole number typed in Italian («1.800»): null when it is not one. */
const wholeNumber = (text: string): number | null => {
  const clean = text.replace(/[.\s]/g, '');
  return /^\d{1,9}$/.test(clean) ? Number(clean) : null;
};

function Problem({ error }: { error: unknown }) {
  return (
    <p className="error" role="alert">
      {describeExciseError(error)}
    </p>
  );
}

const invoiceText = (l: RefundLine) =>
  `${l.creditNote ? 'Nota di credito' : 'Fattura'} ${l.invoiceNumber ? `n. ${l.invoiceNumber}` : ''}${
    l.invoiceDate ? ` del ${dayLabel(l.invoiceDate)}` : ''
  }`;

export function RefundTab({
  base,
  quarter,
  setQuarter,
  onOpenInvoice,
}: {
  base: string;
  quarter: string;
  setQuarter: (q: string) => void;
  onOpenInvoice: (id: string) => void;
}) {
  const { api, download } = useSession();
  const refund = useQuery({
    queryKey: ['excise', base, 'refund', quarter],
    queryFn: () => api<RefundView>(`${base}/refund?quarter=${quarter}`),
  });
  const [open, setOpen] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'pdf' | 'xlsx' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const save = async (format: 'pdf' | 'xlsx') => {
    setError(null);
    setExporting(format);
    try {
      const { blob, fileName } = await download(
        `${base}/refund/export?quarter=${quarter}&format=${format}`,
      );
      saveBlob(blob, fileName);
    } catch (err: unknown) {
      setError(err);
    } finally {
      setExporting(null);
    }
  };
  const view = refund.data;
  const InvoiceLink = ({ id, children }: { id: string; children: string }) => (
    <button type="button" className="link" onClick={() => onOpenInvoice(id)}>
      {children}
    </button>
  );
  return (
    <>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          onClick={() => setQuarter(shiftQuarter(quarter, -1))}
        >
          ← Trimestre prima
        </button>
        <strong>{quarterLabel(quarter)}</strong>
        <button
          type="button"
          className="secondary"
          onClick={() => setQuarter(shiftQuarter(quarter, 1))}
        >
          Trimestre dopo →
        </button>
      </div>
      {refund.isError && <Problem error={refund.error} />}
      {!view && !refund.isError && <p className="muted">Calcolo…</p>}
      {view?.window && (
        <p className="muted">
          Finestra ADM per la dichiarazione: dal {dayLabel(view.window.opens)} al{' '}
          {dayLabel(view.window.closes)} (da verificare sull’informativa ADM del trimestre; è in
          «Scadenze»).
        </p>
      )}
      {view?.window &&
        view.delegationUntil &&
        romeDay(view.delegationUntil) < view.window.closes && (
          <p className="warn" role="status">
            La delega finisce il {dayLabel(romeDay(view.delegationUntil))}, prima della chiusura
            della finestra ADM: chiedi all’impresa di rinnovarla.
          </p>
        )}
      {view && !view.rateTable && (
        <p className="warn" role="status">
          La tabella delle aliquote del {quarterLabel(view.quarter)} non è ancora pubblicata nella
          console: il rimborso non si può calcolare.
        </p>
      )}
      {view?.rateTable && (
        <>
          <section className="card" aria-label="Totale del trimestre">
            <h2>
              Rimborso: {numberLabel(view.totals.refund)} € su {numberLabel(view.totals.liters)}{' '}
              litri di gasolio
            </h2>
            <p className="muted">
              Tabella aliquote {view.rateTable.quarter} versione {view.rateTable.version}
              {view.rateTable.verified ? '' : ' (non ancora verificata sull’informativa ADM)'} ·
              arrotondamento {view.rounding} · solo le fatture validate · riepilogo di lavoro, non è
              la dichiarazione.
            </p>
            {view.canExport !== false && (
              <div className="actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={exporting !== null}
                  onClick={() => void save('pdf')}
                >
                  {exporting === 'pdf' ? 'Preparo il PDF…' : 'Scarica il PDF'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={exporting !== null}
                  onClick={() => void save('xlsx')}
                >
                  {exporting === 'xlsx' ? 'Preparo l’Excel…' : 'Scarica l’Excel'}
                </button>
              </div>
            )}
            {error !== null && <Problem error={error} />}
          </section>
          <DeclarationSection base={base} view={view} />
        </>
      )}
      {view && view.anomalies.length > 0 && (
        <section aria-label="Anomalie del trimestre">
          <h3>
            Da sistemare prima della dichiarazione
            {view.blocking > 0 ? ` (${view.blocking} da risolvere)` : ''}
          </h3>
          <ul>
            {view.anomalies.map((a, i) => (
              <li key={`${a.code}-${i}`}>
                <strong>{a.blocking ? 'Da risolvere' : 'Avviso'}:</strong> {a.message}
                {a.invoices.map((inv) => (
                  <Fragment key={inv.id}>
                    {' '}
                    <InvoiceLink id={inv.id}>{`Apri ${inv.label}`}</InvoiceLink>
                  </Fragment>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
      {view?.rateTable && view.canManage && view.kmPlan.some((k) => k.total !== null) && (
        <section aria-label="Km per quadro">
          <h3>Km per quadro</h3>
          <p className="muted">
            I km del trimestre di ogni mezzo vanno divisi tra i suoi quadri: la proposta li divide
            in proporzione ai litri. Confermali o correggili; la somma deve restare quella letta sul
            contachilometri.
          </p>
          {view.kmPlan
            .filter((k) => k.total !== null)
            .map((k) => (
              <KmForm
                key={`${k.plate}|${view.fingerprint}`}
                base={base}
                quarter={quarter}
                plan={k}
              />
            ))}
        </section>
      )}
      {view?.rateTable && view.rows.length === 0 && (
        <p className="muted">Nessun rifornimento di gasolio validato in questo trimestre.</p>
      )}
      {view?.rateTable &&
        view.byQuadro.map((q) => {
          const rows = view.rows.filter((r) => r.quadro === q.quadro);
          return (
            <section key={q.quadro} aria-label={`Quadro ${q.quadro}`}>
              <h3>
                Quadro {q.quadro} · {numberLabel(rows[0]?.refundPer1000L ?? null)} € ogni 1.000
                litri
              </h3>
              <table className="list" aria-label={`Righe del quadro ${q.quadro}`}>
                <thead>
                  <tr>
                    <th>Targa</th>
                    <th>Possesso</th>
                    <th>Litri</th>
                    <th>Km (o ore)</th>
                    <th>Rimborso (€)</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const key = `${r.plate}|${r.quadro}`;
                    return (
                      <Fragment key={key}>
                        <tr>
                          <td data-label="Targa">
                            {r.plate}
                            {r.special ? ' (mezzo speciale)' : ''}
                          </td>
                          <td data-label="Possesso">
                            {dayLabel(r.possessionFrom)} – {dayLabel(r.possessionTo)}
                          </td>
                          <td data-label="Litri">
                            <button
                              type="button"
                              className="link"
                              aria-expanded={open === key}
                              onClick={() => setOpen(open === key ? null : key)}
                            >
                              {numberLabel(r.liters)}
                            </button>{' '}
                            <span className="muted">
                              ({r.refuels} {r.refuels === 1 ? 'rifornimento' : 'rifornimenti'})
                            </span>
                          </td>
                          <td data-label="Km (o ore)">
                            {r.km === null
                              ? 'mancanti'
                              : `${numberLabel(String(r.km), 0)} ${r.unit}`}
                            {r.kmSource === 'PROPOSED' ? ' (proposti, da confermare)' : ''}
                          </td>
                          <td data-label="Rimborso (€)">{numberLabel(r.refund)}</td>
                        </tr>
                        {open === key && (
                          <tr>
                            <td colSpan={5}>
                              <ul aria-label={`Rifornimenti di ${r.plate} nel quadro ${r.quadro}`}>
                                {r.lines.map((l) => (
                                  <li key={l.lineId}>
                                    {dayLabel(l.refuelDate)}
                                    {l.refuelTime ? ` ${l.refuelTime}` : ''} ·{' '}
                                    {numberLabel(l.liters)} litri ·{' '}
                                    <InvoiceLink id={l.invoiceId}>{invoiceText(l)}</InvoiceLink>
                                  </li>
                                ))}
                              </ul>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  <tr>
                    <td data-label="Targa">
                      <strong>Totale quadro</strong>
                    </td>
                    <td />
                    <td data-label="Litri">
                      <strong>{numberLabel(q.liters)}</strong>
                    </td>
                    <td />
                    <td data-label="Rimborso (€)">
                      <strong>{numberLabel(q.refund)}</strong>
                    </td>
                  </tr>
                </tbody>
              </table>
            </section>
          );
        })}
      {view?.rateTable && view.excluded.length > 0 && (
        <details>
          <summary>Righe lasciate fuori dal calcolo ({view.excluded.length})</summary>
          <ul aria-label="Righe lasciate fuori dal calcolo">
            {view.excluded.map((l) => (
              <li key={l.lineId}>
                {l.plate ?? 'senza targa'} · {LINE_PRODUCT_LABELS[l.product]} ·{' '}
                {dayLabel(l.refuelDate)} · {numberLabel(l.liters)} litri: {l.reason}{' '}
                <InvoiceLink id={l.invoiceId}>{invoiceText(l)}</InvoiceLink>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** The km of one vehicle in each of its quadri: they must add up to the km of the quarter. */
function KmForm({ base, quarter, plan }: { base: string; quarter: string; plan: KmPlan }) {
  const { api } = useSession();
  const qc = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(plan.quadri.map((q) => [q.quadro, q.km === null ? '' : String(q.km)])),
  );
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/refund/km`, {
        method: 'PUT',
        body: {
          quarter,
          plate: plan.plate,
          km: plan.quadri.map((q) => ({ quadro: q.quadro, km: wholeNumber(values[q.quadro]) })),
        },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['excise', base] }),
  });
  const numbers = plan.quadri.map((q) => wholeNumber(values[q.quadro] ?? ''));
  const sum = numbers.reduce<number>((s, n) => s + (n ?? 0), 0);
  const valid = numbers.every((n) => n !== null) && sum === plan.total;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) save.mutate();
  };
  return (
    <form onSubmit={submit} aria-label={`Km di ${plan.plate} per quadro`}>
      <fieldset>
        <legend>
          {plan.plate}: {numberLabel(String(plan.total), 0)} {plan.unit} nel trimestre ·{' '}
          {plan.source === 'DECLARED' ? 'confermati' : 'proposti in proporzione ai litri'}
        </legend>
        <div className="actions">
          {plan.quadri.map((q) => (
            <label key={q.quadro}>
              {`Quadro ${q.quadro} (${numberLabel(q.liters)} litri)`}
              <input
                inputMode="numeric"
                aria-label={`${plan.unit === 'ore' ? 'Ore' : 'Km'} di ${plan.plate} nel quadro ${q.quadro}`}
                value={values[q.quadro] ?? ''}
                onChange={(e) => setValues({ ...values, [q.quadro]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <p className={valid ? 'muted' : 'warn'}>
          Somma: {numberLabel(String(sum), 0)} su {numberLabel(String(plan.total), 0)} {plan.unit}
        </p>
        <button type="submit" disabled={!valid || save.isPending}>
          {plan.source === 'DECLARED'
            ? `Salva i km di ${plan.plate}`
            : `Conferma i km di ${plan.plate}`}
        </button>
        {save.isError && <Problem error={save.error} />}
      </fieldset>
    </form>
  );
}

/** The declaration of the quarter: the one in force, the approval, the versions, the sending. */
function DeclarationSection({ base, view }: { base: string; view: RefundView }) {
  const { download } = useSession();
  const [error, setError] = useState<unknown>(null);
  const file = async (d: DeclarationSummary, format: 'pdf' | 'xlsx') => {
    setError(null);
    try {
      const { blob, fileName } = await download(
        `${base}/declarations/${d.id}/export?format=${format}`,
      );
      saveBlob(blob, fileName);
    } catch (err: unknown) {
      setError(err);
    }
  };
  const current = view.current;
  const older = view.declarations.filter((d) => d.superseded);
  return (
    <section className="card" aria-label="Dichiarazione del trimestre">
      <h3>Dichiarazione del {quarterLabel(view.quarter)}</h3>
      {current ? (
        <>
          <p>
            <strong>Versione {current.version} approvata</strong> il {timeLabel(current.approvedAt)}{' '}
            da {current.approvedBy}: {numberLabel(current.totalRefund)} € su{' '}
            {numberLabel(current.totalLiters)} litri, {current.modeLabel}.
            {current.reason ? ` Motivo della nuova versione: ${current.reason}.` : ''}
          </p>
          {view.canExport !== false && (
            <div className="actions">
              <button type="button" className="secondary" onClick={() => void file(current, 'pdf')}>
                Scarica il PDF approvato
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => void file(current, 'xlsx')}
              >
                Scarica l’Excel approvato
              </button>
            </div>
          )}
          <SentPart base={base} declaration={current} canManage={view.canManage} />
        </>
      ) : (
        <p className="muted">Nessuna dichiarazione approvata per questo trimestre.</p>
      )}
      {view.changed && current && (
        <p className="warn" role="status">
          Il calcolo di oggi è diverso dalla versione {current.version} approvata: se va dichiarato,
          approva una nuova versione con il motivo.
        </p>
      )}
      {(!current || view.changed) &&
        (view.canApprove ? (
          view.blocking > 0 || view.rows.length === 0 ? (
            <p className="muted">
              Si approva quando non resta nessuna anomalia da risolvere
              {view.blocking > 0 ? ` (ora ${view.blocking})` : ''}.
            </p>
          ) : (
            <ApproveForm base={base} view={view} />
          )
        ) : (
          <p className="muted">
            La dichiarazione la approva un amministratore dell’impresa, o l’associazione con una
            delega che comprende «Approva».
          </p>
        ))}
      {older.length > 0 && (
        <details>
          <summary>Versioni sostituite ({older.length})</summary>
          <ul aria-label="Versioni sostituite">
            {older.map((d) => (
              <li key={d.id}>
                Versione {d.version} · approvata il {timeLabel(d.approvedAt)} da {d.approvedBy} ·{' '}
                {numberLabel(d.totalRefund)} € · sostituita il {timeLabel(d.supersededAt ?? '')}{' '}
                {view.canExport !== false && (
                  <button type="button" className="link" onClick={() => void file(d, 'pdf')}>
                    {`Scarica il PDF della versione ${d.version}`}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {error !== null && <Problem error={error} />}
    </section>
  );
}

function ApproveForm({ base, view }: { base: string; view: RefundView }) {
  const { api } = useSession();
  const qc = useQueryClient();
  const [mode, setMode] = useState<RefundMode | null>(view.current?.mode ?? null);
  const [statement, setStatement] = useState(false);
  const [ratesChecked, setRatesChecked] = useState(false);
  const [reason, setReason] = useState('');
  const verified = view.rateTable?.verified === true;
  const needsReason = view.current !== null;
  const approve = useMutation({
    mutationFn: () =>
      api<DeclarationSummary>(`${base}/declarations`, {
        method: 'POST',
        body: {
          quarter: view.quarter,
          fingerprint: view.fingerprint,
          mode,
          statement: true,
          ratesChecked: verified ? false : ratesChecked,
          ...(needsReason ? { reason } : {}),
        },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['excise', base] }),
  });
  const ready =
    mode !== null &&
    statement &&
    (verified || ratesChecked) &&
    (!needsReason || reason.trim().length >= 3);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) approve.mutate();
  };
  return (
    <form onSubmit={submit} aria-label="Approva la dichiarazione">
      <p>
        Approvi {numberLabel(view.totals.refund)} € su {numberLabel(view.totals.liters)} litri, come
        nel riepilogo qui sotto: poi non si modifica più, ogni cambiamento sarà una nuova versione.
      </p>
      <fieldset>
        <legend>Come usare il credito</legend>
        {MODE_OPTIONS.map((o) => (
          <label key={o.value}>
            <input
              type="radio"
              name="mode"
              checked={mode === o.value}
              onChange={() => setMode(o.value)}
            />{' '}
            {o.label}
          </label>
        ))}
      </fieldset>
      {needsReason && (
        <label>
          Perché sostituisci la versione {view.current?.version}
          <textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      {!verified && (
        <label>
          <input
            type="checkbox"
            checked={ratesChecked}
            onChange={(e) => setRatesChecked(e.target.checked)}
          />{' '}
          Ho controllato le aliquote sull’informativa ADM del trimestre (la tabella non è ancora
          verificata).
        </label>
      )}
      <label>
        <input
          type="checkbox"
          checked={statement}
          onChange={(e) => setStatement(e.target.checked)}
        />{' '}
        {STATEMENT}
      </label>
      <button type="submit" disabled={!ready || approve.isPending}>
        {approve.isPending ? 'Approvo…' : 'Approva la dichiarazione'}
      </button>
      {approve.isError && <Problem error={approve.error} />}
    </form>
  );
}

function SentPart({
  base,
  declaration,
  canManage,
}: {
  base: string;
  declaration: DeclarationSummary;
  canManage: boolean;
}) {
  const { api } = useSession();
  const qc = useQueryClient();
  const [date, setDate] = useState(todayInRome);
  const [channel, setChannel] = useState<SendChannel>('EDI');
  const [protocol, setProtocol] = useState('');
  const [outcome, setOutcome] = useState('');
  const [rejected, setRejected] = useState(false);
  // ART-A5: the compensation in F24 is sent only through E.D.I.; the PEC is for money only.
  const channels = CHANNEL_OPTIONS.filter((o) =>
    declaration.mode === 'COMPENSATION' ? o.value === 'EDI' : true,
  );
  const post = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) =>
      api<DeclarationSummary>(`${base}/declarations/${declaration.id}${path}`, {
        method: 'POST',
        body,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['excise', base] }),
  });
  const sent = declaration.sent;
  return (
    <>
      {sent ? (
        <p>
          Inviata il {dayLabel(sent.date)} con {sent.channelLabel}
          {sent.protocol ? ` (protocollo ${sent.protocol})` : ''}.
          {declaration.outcome ? ` Esito: ${declaration.outcome.text}` : ''}
        </p>
      ) : canManage ? (
        <form
          aria-label="Segna come inviata"
          onSubmit={(e) => {
            e.preventDefault();
            post.mutate({
              path: '/sent',
              body: { date, channel, protocol: protocol.trim() || null },
            });
          }}
        >
          <p className="muted">
            L’invio all’Agenzia delle Dogane si fa a mano, con i canali ufficiali: qui si annota.
            {declaration.mode === 'COMPENSATION'
              ? ' Con la compensazione in F24 si invia solo con il servizio telematico E.D.I.'
              : ' Per il rimborso in denaro vale anche la PEC.'}
          </p>
          <div className="actions">
            <label>
              Data di invio
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label>
              Canale
              <select value={channel} onChange={(e) => setChannel(e.target.value as SendChannel)}>
                {channels.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                    {o.value === 'PAPER' ? ' (residuale)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Protocollo
              <input
                value={protocol}
                maxLength={80}
                onChange={(e) => setProtocol(e.target.value)}
              />
            </label>
          </div>
          <button type="submit" disabled={post.isPending}>
            Segna come inviata
          </button>
        </form>
      ) : (
        <p className="muted">Non ancora segnata come inviata.</p>
      )}
      {sent && !declaration.outcome && canManage && (
        <form
          aria-label="Esito dell’Agenzia delle Dogane"
          onSubmit={(e) => {
            e.preventDefault();
            post.mutate({ path: '/outcome', body: { outcome, ...(rejected ? { rejected } : {}) } });
          }}
        >
          <label>
            Esito dell’Agenzia delle Dogane
            <textarea
              value={outcome}
              maxLength={1000}
              onChange={(e) => setOutcome(e.target.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={rejected}
              onChange={(e) => setRejected(e.target.checked)}
            />{' '}
            L’Agenzia ha respinto la dichiarazione
          </label>
          <button type="submit" disabled={post.isPending || outcome.trim().length < 3}>
            Annota l’esito
          </button>
        </form>
      )}
      {post.isError && <Problem error={post.error} />}
    </>
  );
}
