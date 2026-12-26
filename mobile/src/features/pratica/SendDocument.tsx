import { useMutation } from '@tanstack/react-query';
import { Camera, FolderOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { ApiError, describeError } from '@/api/http';
import { sizeLabel } from '@/api/practices';
import { useSession } from '@/session/session';

/** A che cosa risponde il file: una richiesta, un documento previsto, o niente di preciso. */
export type Target = { requestId?: string; expectedKey?: string; label: string | null };

type Sent = { fulfilledRequest?: unknown };

/** Nessuna risposta, o un intermediario che ha rinunciato: il file può essere arrivato lo stesso. */
const uncertain = (err: unknown) => err instanceof ApiError && [0, 502, 504].includes(err.status);

export function SendDocument({
  practiceId,
  target,
  onSent,
  onUncertain,
  onCancel,
}: {
  practiceId: string;
  target: Target;
  onSent: (message: string) => void;
  onUncertain: () => void;
  onCancel: () => void;
}) {
  const { api } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  // Si apre in risposta a un tocco più in basso o più in alto: ci si porta la persona.
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView?.({ block: 'start' });
  }, []);

  const send = useMutation({
    mutationFn: (input: { file: File; again: boolean }) => {
      const form = new FormData();
      if (target.expectedKey) form.append('expectedKey', target.expectedKey);
      if (target.requestId) form.append('requestId', target.requestId);
      form.append('file', input.file);
      return api<Sent>(
        `/practices/${practiceId}/attachments${input.again ? '?allowDuplicate=true' : ''}`,
        { method: 'POST', form },
      );
    },
    onSuccess: (sent) =>
      onSent(
        sent.fulfilledRequest
          ? 'Documento inviato: la richiesta è soddisfatta.'
          : 'Documento inviato.',
      ),
    onError: (err) => {
      if (uncertain(err)) onUncertain();
    },
  });
  const duplicate = send.error instanceof ApiError && send.error.code === 'DUPLICATE_ATTACHMENT';

  const choose = (input: HTMLInputElement) => {
    const chosen = input.files?.[0];
    // Così si può scegliere di nuovo lo stesso file.
    input.value = '';
    if (!chosen) return;
    send.reset();
    setFile(chosen);
  };

  return (
    <section className="documenti-panel send" aria-labelledby="invio">
      <h2 id="invio" ref={title} tabIndex={-1} className="documenti-panel__title">
        Manda un documento
      </h2>
      {target.label && <p className="documenti-panel__meta">{target.label}</p>}

      <div className="send__choices" aria-busy={send.isPending}>
        <label className="send__choice">
          <Camera size={20} strokeWidth={1.6} aria-hidden />
          Scatta una foto
          <input
            type="file"
            accept="image/*"
            capture="environment"
            disabled={send.isPending}
            onChange={(e) => choose(e.target)}
          />
        </label>
        <label className="send__choice">
          <FolderOpen size={20} strokeWidth={1.6} aria-hidden />
          Scegli un file
          {/* Tipi precisi, non image/*: così l'iPhone converte da solo le foto HEIC in JPEG. */}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            disabled={send.isPending}
            onChange={(e) => choose(e.target)}
          />
        </label>
      </div>
      {file && (
        <p className="documenti-note">
          Scelto: {file.name} ({sizeLabel(file.size)})
        </p>
      )}

      {send.isPending && (
        <p className="documenti-note" role="status">
          Invio e lettura in corso: tieni aperta l’app…
        </p>
      )}
      {send.isError && (
        <p className="access__error" role="alert">
          {uncertain(send.error)
            ? 'Non so se il documento è arrivato: controlla tra i file inviati prima di mandarlo di nuovo.'
            : describeError(send.error)}
        </p>
      )}

      <div className="file-opener__actions">
        <button
          type="button"
          className="documenti-open"
          disabled={!file || send.isPending}
          onClick={() => file && send.mutate({ file, again: duplicate })}
        >
          {duplicate ? 'Manda comunque' : 'Manda'}
        </button>
        <button
          type="button"
          className="documenti-back"
          disabled={send.isPending}
          onClick={onCancel}
        >
          Annulla
        </button>
      </div>
    </section>
  );
}
