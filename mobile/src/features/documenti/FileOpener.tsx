import { FileText } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { describeError } from '@/api/http';

type Opened = { url: string; file: File };

/** Solo queste si disegnano nella pagina; il resto si salva o si condivide, mai si esegue. */
const PICTURES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function shareable(file: File): boolean {
  try {
    return navigator.canShare?.({ files: [file] }) ?? false;
  } catch {
    return false;
  }
}

/**
 * Un file del server: si legge quando la persona lo apre, resta in memoria finché è aperto e si
 * salva sul telefono solo con «Salva».
 */
export function FileOpener({
  name,
  load,
  children,
}: {
  name: string;
  load: () => Promise<Blob>;
  /** Che cosa si legge nella riga, accanto al nome. */
  children?: ReactNode;
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const present = useRef(false);

  useEffect(() => {
    present.current = true;
    return () => {
      present.current = false;
    };
  }, []);
  useEffect(() => () => void (opened && URL.revokeObjectURL(opened.url)), [opened]);

  const toggle = async () => {
    if (opened) {
      setOpened(null);
      return;
    }
    setBusy(true);
    setError(null);
    setBroken(false);
    try {
      const blob = await load();
      if (!present.current) return;
      const file = new File([blob], name, { type: blob.type });
      setOpened({ file, url: URL.createObjectURL(file) });
    } catch (err: unknown) {
      if (present.current) setError(describeError(err));
    } finally {
      if (present.current) setBusy(false);
    }
  };

  const picture = opened !== null && PICTURES.has(opened.file.type) && !broken;
  return (
    <div className="file-opener">
      <button
        type="button"
        className="documenti-check"
        aria-expanded={opened !== null}
        disabled={busy}
        onClick={() => void toggle()}
      >
        <FileText size={18} strokeWidth={1.7} aria-hidden />
        <span className="documenti-check__body">
          <span className="documenti-check__name">{name}</span>
          {children}
        </span>
        <span className="documenti-status">{busy ? 'Apro…' : opened ? 'Chiudi' : 'Apri'}</span>
      </button>
      {error && (
        <p className="access__error" role="alert">
          {error}
        </p>
      )}
      {opened && (
        <div className="file-opener__content">
          {picture ? (
            <img src={opened.url} alt={`Anteprima di ${name}`} onError={() => setBroken(true)} />
          ) : (
            <p className="documenti-note">Il file è pronto: salvalo o condividilo per leggerlo.</p>
          )}
          <div className="file-opener__actions">
            <a className="documenti-back" href={opened.url} download={name}>
              Salva
            </a>
            {shareable(opened.file) && (
              <button
                type="button"
                className="documenti-back"
                // Chi chiude il pannello di condivisione non ha sbagliato nulla.
                onClick={() =>
                  void navigator.share({ files: [opened.file] }).catch(() => undefined)
                }
              >
                Condividi
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
