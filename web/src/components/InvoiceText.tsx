import { useQuery } from '@tanstack/react-query';

import { describeExciseError, type InvoiceTextView } from '../api/excise';
import { useSession } from '../session/session';

/**
 * SPE F4: an invoice read from its electronic file, as the text the server writes from its fields.
 * The XML itself is never opened in the browser.
 */
export function InvoiceText({ path }: { path: string }) {
  const { api } = useSession();
  const text = useQuery({
    queryKey: ['excise', 'invoice-text', path],
    queryFn: () => api<InvoiceTextView>(path),
  });
  return (
    <section className="excise-text" aria-label="Testo della fattura elettronica">
      {text.isError && (
        <p className="error" role="alert">
          {describeExciseError(text.error)}
        </p>
      )}
      {!text.data && !text.isError && <p className="muted">Carico la fattura…</p>}
      {text.data && (
        <>
          <p className="muted">
            Scritto da SinfonIA con i dati del file elettronico.
            {text.data.signed ? ' La firma digitale del file non è stata verificata.' : ''}
          </p>
          <pre tabIndex={0}>{text.data.lines.join('\n')}</pre>
        </>
      )}
    </section>
  );
}
