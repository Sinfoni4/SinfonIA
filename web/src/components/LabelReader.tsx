import { useEffect, useId, useRef, useState } from 'react';

import { ApiError, describeError } from '../api/client';
import {
  canReadLabels,
  LABEL_FIELDS,
  LABEL_SCHEMA,
  MAX_LABEL_PHOTOS,
  openQuestions,
  PHOTO_TYPES,
  readablePhoto,
  readingText,
  type PerceptionChannel,
  type PhotoAdvice,
  type ReadingDraft,
  type ReadingField,
  type ReadingJob,
} from '../api/perception';
import { useSession } from '../session/session';

const POLL_MS = 1500;
const SLOW_MS = 60_000;

type Photo = { key: string; file: File; url: string; advice: PhotoAdvice['issues'] };
type Step =
  | { name: 'closed' }
  | { name: 'photos' }
  | { name: 'reading'; jobId: string | null }
  | { name: 'failed' }
  | { name: 'review'; draft: ReadingDraft };

/**
 * SPE F8b: from the photos of a label to values a person has checked, the same in the dashboard and
 * in the Mini App. Advice on each photo before the reading, a wait that can always be left, every
 * value with the line or the code it comes from, the questions with their answers to touch. What
 * comes out only fills in a form: `onUse` gets the reading, and the save of that form closes it.
 * Not shown where the reading is off.
 */
export function LabelReader({
  title,
  channel,
  doneLabel,
  onUse,
}: {
  /** The button that opens it: «Fotografa l’etichetta». */
  title: string;
  channel: PerceptionChannel;
  doneLabel: string;
  onUse: (draft: ReadingDraft) => void;
}) {
  const { state: session, api } = useSession();
  const headingId = useId();
  const [step, setStep] = useState<Step>({ name: 'closed' });
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The same photos sent again after a lost answer are the same job on the server.
  const requestKey = useRef<string | null>(null);
  /** Changes whenever the person leaves: an answer that arrives later is dropped. */
  const turn = useRef(0);
  const urls = useRef(new Set<string>());

  useEffect(() => {
    const made = urls.current;
    return () => {
      turn.current += 1;
      made.forEach((url) => URL.revokeObjectURL(url));
      made.clear();
    };
  }, []);

  const jobId = step.name === 'reading' ? step.jobId : null;
  useEffect(() => {
    if (!jobId) return;
    const mine = turn.current;
    const began = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      try {
        const job = await api<ReadingJob>(`/v1/perception/jobs/${jobId}`);
        if (turn.current !== mine) return;
        if (job.status === 'read' && job.draftId) {
          const draft = await api<ReadingDraft>(`/v1/perception/drafts/${job.draftId}`);
          if (turn.current === mine) setStep({ name: 'review', draft });
          return;
        }
        if (job.status !== 'queued' && job.status !== 'processing') {
          setStep({ name: 'failed' });
          return;
        }
        setError(null);
      } catch (err: unknown) {
        if (turn.current !== mine) return;
        setError(describeError(err));
        // Without network it is tried again; a refusal will not change.
        if (err instanceof ApiError && err.status !== 0 && err.status < 500) {
          setStep({ name: 'failed' });
          return;
        }
      }
      if (Date.now() - began > SLOW_MS) setSlow(true);
      timer = setTimeout(() => void look(), POLL_MS);
    };
    void look();
    return () => clearTimeout(timer);
  }, [jobId, api]);

  if (session.status !== 'ready' || !canReadLabels(session.me)) return null;
  const mini = channel === 'tma';
  const link = mini ? 'ma-link' : 'link';
  const main = mini ? 'ma-primary' : '';

  const close = () => {
    turn.current += 1;
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current.clear();
    requestKey.current = null;
    setPhotos([]);
    setBusy(false);
    setSlow(false);
    setError(null);
    setStep({ name: 'closed' });
  };

  const add = async (files: File[]) => {
    const mine = turn.current;
    setBusy(true);
    setError(null);
    let room = MAX_LABEL_PHOTOS - photos.length;
    for (const original of files) {
      if (room === 0) {
        setError(`Al massimo ${MAX_LABEL_PHOTOS} foto per etichetta.`);
        break;
      }
      const file = await readablePhoto(original);
      if (turn.current !== mine) return;
      if (!file) {
        setError('Questa foto non si apre qui: scegline una in JPEG, PNG o WebP.');
        continue;
      }
      const form = new FormData();
      form.append('file', file);
      try {
        const advice = await api<PhotoAdvice>('/v1/perception/media/quality-check', {
          method: 'POST',
          form,
        });
        if (turn.current !== mine) return;
        const url = URL.createObjectURL(file);
        urls.current.add(url);
        requestKey.current = null;
        setPhotos((old) => [...old, { key: url, file, url, advice: advice.issues }]);
        room -= 1;
      } catch (err: unknown) {
        if (turn.current !== mine) return;
        setError(describeError(err));
      }
    }
    setBusy(false);
  };

  const remove = (photo: Photo) => {
    URL.revokeObjectURL(photo.url);
    urls.current.delete(photo.url);
    requestKey.current = null;
    setPhotos((old) => old.filter((p) => p !== photo));
  };

  const read = async () => {
    const mine = turn.current;
    setError(null);
    setSlow(false);
    setStep({ name: 'reading', jobId: null });
    requestKey.current ??= `label-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const form = new FormData();
    // The fields before the files: the server reads them in order.
    form.append('channel', channel);
    form.append('schemaId', LABEL_SCHEMA);
    form.append('role', 'product_label');
    for (const p of photos) form.append('file', p.file);
    try {
      const job = await api<ReadingJob>('/v1/perception/jobs', {
        method: 'POST',
        form,
        headers: { 'idempotency-key': requestKey.current },
      });
      if (turn.current === mine) setStep({ name: 'reading', jobId: job.id });
    } catch (err: unknown) {
      if (turn.current !== mine) return;
      setError(describeError(err));
      setStep({ name: 'photos' });
    }
  };

  const correct = async (draft: ReadingDraft, field: string, value: string | null) => {
    const mine = turn.current;
    setBusy(true);
    setError(null);
    try {
      const next = await api<ReadingDraft>(`/v1/perception/drafts/${draft.id}/corrections`, {
        method: 'POST',
        body: { field, value, version: draft.version },
      });
      if (turn.current === mine) setStep({ name: 'review', draft: next });
      return true;
    } catch (err: unknown) {
      if (turn.current !== mine) return false;
      setError(describeError(err));
      if (err instanceof ApiError && err.code === 'PERCEPTION_STATE_CHANGED') {
        const fresh = await api<ReadingDraft>(`/v1/perception/drafts/${draft.id}`).catch(
          () => null,
        );
        if (fresh && turn.current === mine) setStep({ name: 'review', draft: fresh });
      }
      return false;
    } finally {
      if (turn.current === mine) setBusy(false);
    }
  };

  /** Given up: closed on the server too; if that fails it expires by itself. */
  const discard = (draft: ReadingDraft) => {
    void api(`/v1/perception/drafts/${draft.id}/reject`, {
      method: 'POST',
      body: { reason: 'Scartata: la persona compila a mano' },
    }).catch(() => undefined);
    close();
  };

  if (step.name === 'closed') {
    return (
      <p className="label-reader-open">
        <button
          type="button"
          className={mini ? 'ma-primary' : 'secondary'}
          onClick={() => setStep({ name: 'photos' })}
        >
          {title}
        </button>
      </p>
    );
  }

  return (
    <section
      className={`label-reader ${mini ? 'ma-reader' : ''}`.trim()}
      aria-labelledby={headingId}
      // Inside a form: Enter in a field here must not save the entry.
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
      }}
    >
      <h3 id={headingId}>{title}</h3>
      {error && (
        <p className={mini ? 'ma-message error' : 'error'} role="alert">
          {error}
        </p>
      )}

      {step.name === 'photos' && (
        <>
          <p className={mini ? 'ma-muted' : 'muted'}>
            Una foto del davanti, con il nome, e una del testo con il numero di registrazione, da
            vicino. Al massimo {MAX_LABEL_PHOTOS}.
          </p>
          {photos.length > 0 && (
            <ul className="label-photos">
              {photos.map((p, i) => (
                <li key={p.key}>
                  <img src={p.url} alt={`Foto ${i + 1} dell’etichetta`} />
                  <div>
                    {p.advice.length === 0 ? (
                      <p>Foto {i + 1}: va bene</p>
                    ) : (
                      p.advice.map((a) => <p key={a.code}>{a.message}</p>)
                    )}
                    <button type="button" className={link} onClick={() => remove(p)}>
                      Togli la foto {i + 1}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {busy && <p role="status">Controllo la foto…</p>}
          {photos.length < MAX_LABEL_PHOTOS && (
            <div className="label-pick">
              <PickPhoto label="Scatta una foto" camera disabled={busy} onPick={add} />
              <PickPhoto label="Scegli dalle foto" disabled={busy} onPick={add} />
            </div>
          )}
          <span className="actions">
            <button
              type="button"
              className={main}
              disabled={photos.length === 0 || busy}
              onClick={() => void read()}
            >
              Leggi l’etichetta
            </button>
            <button type="button" className={link} onClick={close}>
              Annulla
            </button>
          </span>
        </>
      )}

      {step.name === 'reading' && (
        <>
          <p role="status">
            {slow
              ? 'Ci vuole più del solito: puoi aspettare o compilare a mano.'
              : 'Leggo l’etichetta: di solito bastano pochi secondi per foto.'}
          </p>
          <button type="button" className={link} onClick={close}>
            Compila a mano
          </button>
        </>
      )}

      {step.name === 'failed' && (
        <>
          <p role="status">La lettura non è riuscita. Riprova con altre foto o compila a mano.</p>
          <span className="actions">
            <button
              type="button"
              className={main}
              onClick={() => {
                requestKey.current = null;
                setError(null);
                setStep({ name: 'photos' });
              }}
            >
              Cambia le foto
            </button>
            <button type="button" className={link} onClick={close}>
              Compila a mano
            </button>
          </span>
        </>
      )}

      {step.name === 'review' && (
        <Review
          key={step.draft.version}
          draft={step.draft}
          photos={photos}
          busy={busy}
          mini={mini}
          doneLabel={doneLabel}
          onCorrect={(field, value) => correct(step.draft, field, value)}
          onUse={() => {
            onUse(step.draft);
            close();
          }}
          onDiscard={() => discard(step.draft)}
        />
      )}
    </section>
  );
}

function PickPhoto({
  label,
  camera,
  disabled,
  onPick,
}: {
  label: string;
  camera?: boolean;
  disabled: boolean;
  onPick: (files: File[]) => Promise<void>;
}) {
  return (
    <label className="label-pick-one">
      {label}
      <input
        type="file"
        accept={PHOTO_TYPES}
        {...(camera ? { capture: 'environment' as const } : { multiple: true })}
        disabled={disabled}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          // The same photo can be chosen again after it was taken away.
          e.target.value = '';
          if (files.length) void onPick(files);
        }}
      />
    </label>
  );
}

function Review({
  draft,
  photos,
  busy,
  mini,
  doneLabel,
  onCorrect,
  onUse,
  onDiscard,
}: {
  draft: ReadingDraft;
  photos: Photo[];
  busy: boolean;
  mini: boolean;
  doneLabel: string;
  onCorrect: (field: string, value: string | null) => Promise<boolean>;
  onUse: () => void;
  onDiscard: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState('');
  const link = mini ? 'ma-link' : 'link';
  const muted = mini ? 'ma-muted' : 'muted';
  const questions = openQuestions(draft);
  const asked = new Set(questions.map((q) => q.field));
  // The product and its number are one question.
  if (asked.has('product') || asked.has('registrationNumber')) {
    asked.add('product').add('registrationNumber');
  }
  const warnings = [
    ...new Set(draft.checks.filter((c) => c.code !== 'FIELD_MISSING').map((c) => c.message)),
  ];
  const write = (field: string, label: string, onCancel?: () => void) => (
    <div className="label-write">
      <label>
        {label}
        <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} />
      </label>
      <span className="actions">
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => void onCorrect(field, text.trim())}
        >
          Conferma
        </button>
        {onCancel && (
          <button type="button" className={link} onClick={onCancel}>
            Lascia com’era
          </button>
        )}
      </span>
    </div>
  );

  return (
    <>
      <ul className="label-photos">
        {photos.map((p, i) => (
          <li key={p.key}>
            <a href={p.url} target="_blank" rel="noreferrer">
              <img src={p.url} alt={`Foto ${i + 1} dell’etichetta: apri in grande`} />
            </a>
          </li>
        ))}
      </ul>

      {questions.length > 0 && (
        <fieldset disabled={busy} className="label-question">
          <legend>{questions[0].question}</legend>
          <div className="label-options">
            {questions[0].options.map((o) => (
              <button
                key={o}
                type="button"
                className="secondary"
                onClick={() => void onCorrect(questions[0].field, o)}
              >
                {o}
              </button>
            ))}
            <button
              type="button"
              className={link}
              onClick={() => void onCorrect(questions[0].field, null)}
            >
              Non lo so
            </button>
          </div>
          {editing === null && write(questions[0].field, 'Oppure scrivila tu')}
        </fieldset>
      )}

      <dl className="label-values">
        {LABEL_FIELDS.map((f) => {
          const field = draft.data[f.name];
          const value = field?.value ?? null;
          if (asked.has(f.name) || (value === null && !f.required)) return null;
          return (
            <div key={f.name}>
              <dt>{f.label}</dt>
              <dd>
                {editing === f.name ? (
                  write(f.name, `${f.label}: valore giusto`, () => setEditing(null))
                ) : (
                  <>
                    <strong>{value === null ? 'Non letto' : readingText(value)}</strong>
                    {f.editable && (
                      <button
                        type="button"
                        className={link}
                        aria-label={`${value === null ? 'Scrivi' : 'Correggi'}: ${f.label}`}
                        onClick={() => {
                          setText(value === null ? '' : readingText(value));
                          setEditing(f.name);
                        }}
                      >
                        {value === null ? 'Scrivi' : 'Correggi'}
                      </button>
                    )}
                    {value !== null && field && (
                      <Origin field={field} photos={draft.photos} className={muted} />
                    )}
                  </>
                )}
              </dd>
            </div>
          );
        })}
      </dl>

      {warnings.length > 0 && (
        <ul className="label-warnings" aria-label="Da controllare">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <p className={muted}>
        Non si registra niente finché non salvi. Dosi e intervalli di sicurezza non si leggono: fa
        fede l’etichetta.
      </p>
      <span className="actions">
        <button
          type="button"
          className={mini ? 'ma-primary' : ''}
          disabled={busy || questions.length > 0}
          onClick={onUse}
        >
          {doneLabel}
        </button>
        <button type="button" className={link} onClick={onDiscard}>
          Scarta la lettura
        </button>
      </span>
    </>
  );
}

/** Where a value comes from: the line read, or the code, and on which photo. */
function Origin({
  field,
  photos,
  className,
}: {
  field: ReadingField;
  photos: ReadingDraft['photos'];
  className: string;
}) {
  if (field.source === 'user') {
    return (
      <small className={className}>
        {field.resolution?.status === 'matched'
          ? 'Dal catalogo, con quello che hai scritto'
          : 'Scritto da te'}
      </small>
    );
  }
  const seen = field.evidence.find((e) => e.text);
  const where = seen ? photos.findIndex((p) => p.id === seen.mediaId) + 1 : 0;
  const from = seen
    ? `${seen.box ? 'codice' : 'riga'} «${seen.text}»${where ? `, foto ${where}` : ''}`
    : null;
  return (
    <small className={className}>
      {field.source === 'catalog'
        ? `Dal catalogo${from ? `, trovato con: ${from}` : ''}`
        : from
          ? `Dalla ${from}`.replace('Dalla codice', 'Dal codice')
          : null}
    </small>
  );
}
