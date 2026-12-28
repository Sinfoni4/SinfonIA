import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import { readyFile } from './upright';

import type { SectorModule } from '@/api/http';

import { FILE_TYPES } from '@/api/send-file';
import { LoadProblem } from '@/design-system/LoadProblem';
import { PhotoButton } from '@/features/fotocamera/PhotoButton';

/** Le schermate dei moduli con pagine proprie. `id`: la cosa aperta, se c'è. */
export type ModulePageProps = { module: SectorModule; id: string };

type Loading = {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  data: unknown;
  refetch: () => unknown;
};

/** Una parte della pagina: titolo, lettura in corso o fallita, e che cosa dire se è vuota. */
export function Section({
  title,
  query,
  describe,
  empty,
  children,
}: {
  title: string;
  query?: Loading;
  describe?: (error: unknown) => string;
  /** Da dire quando non c'è nulla; niente se qualcosa c'è. */
  empty?: string | false;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="pratica__section">
        {title}
      </h2>
      {query?.isPending && <p className="documenti-note">Caricamento…</p>}
      {query?.isError && query.data === undefined && (
        <LoadProblem error={query.error} describe={describe} onRetry={() => void query.refetch()} />
      )}
      {empty && (!query || query.data !== undefined) && <p className="documenti-note">{empty}</p>}
      {children}
    </section>
  );
}

/** Le righe di una parte, come elenco. */
export function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="documenti-list module__rows" aria-label={label}>
      {children}
    </ul>
  );
}

/** Quante righe di un elenco lungo si vedono per volta. */
const STEP = 10;

/** Un elenco che può essere lungo: le prime righe, e le altre quando si chiedono. */
export function LongRows<T>({
  label,
  items,
  children,
}: {
  label: string;
  items: T[];
  children: (item: T, index: number) => ReactNode;
}) {
  const [shown, setShown] = useState(STEP);
  const left = items.length - shown;
  return (
    <>
      <Rows label={label}>{items.slice(0, shown).map(children)}</Rows>
      {left > 0 && (
        <button
          type="button"
          className="documenti-back"
          aria-label={`Mostra altri, ${label}`}
          onClick={() => setShown(shown + STEP)}
        >
          Mostra altri ({left})
        </button>
      )}
    </>
  );
}

/** Una riga: si apre se ha dove andare. */
export function Row({
  title,
  notes = [],
  side,
  alert = false,
  to,
}: {
  title: string;
  notes?: Array<string | null | undefined | false>;
  /** A destra: quando, quanto. */
  side?: string;
  /** `side` chiede attenzione. */
  alert?: boolean;
  to?: string;
}) {
  const content = (
    <>
      <span className="module__row-body">
        <span className="documenti-card__title">{title}</span>
        {notes.filter(Boolean).map((note, i) => (
          <span key={i} className="documenti-card__meta">
            {note}
          </span>
        ))}
      </span>
      {side && (
        <span className={`module__row-side${alert ? ' module__row-side--alert' : ''}`}>{side}</span>
      )}
    </>
  );
  return (
    <li>
      {to ? (
        <Link className="documenti-card module__entry module__row" to={to}>
          {content}
        </Link>
      ) : (
        <div className="documenti-card module__row">{content}</div>
      )}
    </li>
  );
}

/** Che cosa è andato storto, o a buon fine. */
export function Problem({ children }: { children: ReactNode }) {
  return (
    <p className="access__error" role="alert">
      {children}
    </p>
  );
}
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="access__notice pratica__notice" role="status">
      {children}
    </p>
  );
}

/** Una foto dalla fotocamera, oppure una foto o un PDF già sul telefono. */
export function FilePicker({
  busy,
  onFiles,
  multiple = false,
  types = FILE_TYPES,
  photo = 'Scatta una foto',
  file = 'Scegli una foto o un PDF',
}: {
  busy: boolean;
  /** Almeno un file; più d'uno solo con `multiple`. */
  onFiles: (files: [File, ...File[]]) => void;
  multiple?: boolean;
  types?: string;
  photo?: string;
  file?: string;
}) {
  const [preparing, setPreparing] = useState(false);
  const choose = (input: HTMLInputElement) => {
    const chosen = [...(input.files ?? [])];
    // Così si può scegliere di nuovo lo stesso file.
    input.value = '';
    prepare(chosen);
  };
  const prepare = ([first, ...others]: File[]) => {
    if (!first) return;
    setPreparing(true);
    void Promise.all([readyFile(first), ...others.map(readyFile)])
      .then(onFiles)
      .finally(() => setPreparing(false));
  };
  return (
    <div className="send__choices" aria-busy={busy || preparing}>
      <PhotoButton
        className="send__choice"
        disabled={busy || preparing}
        onPhoto={(taken) => prepare([taken])}
      >
        {photo}
      </PhotoButton>
      <label className="send__choice">
        {file}
        <input
          type="file"
          accept={types}
          multiple={multiple}
          disabled={busy || preparing}
          onChange={(e) => choose(e.target)}
        />
      </label>
    </div>
  );
}

/**
 * Dopo un invio dall'esito incerto: rilegge dal server che cosa risulta, così la persona vede se
 * c'è già prima di mandarlo di nuovo. Una lettura di prima dell'invio non conta.
 */
export function Uncertain({
  message,
  query,
  children,
}: {
  message: string;
  query: { refetch: () => Promise<{ isSuccess: boolean }> };
  children: ReactNode;
}) {
  const [state, setState] = useState<'reading' | 'read' | 'failed'>('reading');
  const [attempt, setAttempt] = useState(0);
  const { refetch } = query;
  useEffect(() => {
    let shown = true;
    void refetch().then((result) => {
      if (shown) setState(result.isSuccess ? 'read' : 'failed');
    });
    return () => {
      shown = false;
    };
  }, [refetch, attempt]);
  return (
    <>
      <Problem>{message}</Problem>
      <div className="documenti-note">
        {state === 'reading' && 'Controllo che cosa risulta…'}
        {state === 'read' && children}
        {state === 'failed' && (
          <>
            Non riesco a controllare.
            <button
              type="button"
              className="documenti-back"
              onClick={() => {
                setState('reading');
                setAttempt((n) => n + 1);
              }}
            >
              Controlla di nuovo
            </button>
          </>
        )}
      </div>
    </>
  );
}

/** «1.200» può essere milleduecento o uno e due decimi: si chiede, non si indovina. */
export function quantityProblem(text: string, label: string): string | null {
  const clean = text.trim();
  if (!clean) return `Compila «${label}».`;
  if (/^\d{1,3}(\.\d{3})+$/.test(clean)) {
    return `«${label}»: scrivi le migliaia senza punto e i decimali con la virgola.`;
  }
  return null;
}
