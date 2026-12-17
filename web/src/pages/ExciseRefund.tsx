import { useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';

import {
  dayLabel,
  describeExciseError,
  LINE_PRODUCT_LABELS,
  numberLabel,
  quarterLabel,
  shiftQuarter,
  type RefundLine,
  type RefundView,
} from '../api/excise';
import { saveBlob } from '../api/sector';
import { useSession } from '../session/session';

/**
 * Fase ART-A2b (ART-32): the refund of the quarter, computed by the server at every opening with the
 * engine, the published rate table and the validated invoices only. Every row opens on its invoice
 * lines; the anomalies left say what to fix before the declaration (ART-A4). PDF and Excel files
 * of the summary: a working summary, not the declaration.
 */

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
            {error !== null && <Problem error={error} />}
          </section>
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
