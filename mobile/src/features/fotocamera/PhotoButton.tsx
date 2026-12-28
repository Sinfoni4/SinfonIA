import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { canUseCamera, useCamera } from './useCamera';

import { ModalDialog } from '@/design-system/ModalDialog';

import './fotocamera.css';

/**
 * «Scatta una foto» dentro SinfonIA (M11-3). Con la fotocamera del telefono Android può chiudere
 * la pagina per liberare memoria, e la foto si perde senza un errore: qui la pagina resta aperta.
 * Dove il browser non dà la fotocamera si apre quella del telefono.
 */
export function PhotoButton({
  className,
  disabled = false,
  onPhoto,
  children,
}: {
  className: string;
  disabled?: boolean;
  onPhoto: (photo: File) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!canUseCamera()) {
    return (
      <label className={className}>
        {children}
        <PhoneCamera disabled={disabled} onPhoto={onPhoto} />
      </label>
    );
  }
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)}>
        {children}
      </button>
      {open && (
        <CameraDialog
          onClose={() => setOpen(false)}
          onPhoto={(photo) => {
            setOpen(false);
            onPhoto(photo);
          }}
        />
      )}
    </>
  );
}

/** La fotocamera del telefono: un'altra app. */
function PhoneCamera({
  disabled,
  onPhoto,
}: {
  disabled?: boolean;
  onPhoto: (photo: File) => void;
}) {
  return (
    <input
      type="file"
      accept="image/*"
      capture="environment"
      disabled={disabled}
      onChange={(event) => {
        const photo = event.target.files?.[0];
        // Così si può scegliere di nuovo lo stesso file.
        event.target.value = '';
        if (photo) onPhoto(photo);
      }}
    />
  );
}

function CameraDialog({
  onPhoto,
  onClose,
}: {
  onPhoto: (photo: File) => void;
  onClose: () => void;
}) {
  const title = useId();
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);
  const camera = useCamera(!shot);
  const stream = camera.status === 'on' ? camera.stream : null;

  useEffect(() => {
    setReady(false);
    if (video.current) video.current.srcObject = stream;
  }, [stream]);
  useEffect(() => {
    if (shot) return () => URL.revokeObjectURL(shot.url);
  }, [shot]);

  const shoot = async () => {
    const file = video.current && (await frameOf(video.current));
    setFailed(!file);
    if (file) setShot({ file, url: URL.createObjectURL(file) });
  };

  return (
    <ModalDialog labelledBy={title} variant="full" onClose={onClose}>
      <div className="camera">
        <div className="modal__head">
          <h2 id={title} className="modal__title">
            {shot ? 'Si legge bene?' : 'Scatta una foto'}
          </h2>
          <button type="button" className="modal__close" onClick={onClose}>
            Annulla
          </button>
        </div>

        {shot ? (
          <>
            <img className="camera__view" src={shot.url} alt="La foto scattata" />
            <div className="camera__actions">
              <button type="button" className="documenti-back" onClick={() => setShot(null)}>
                Rifai
              </button>
              <button type="button" className="documenti-open" onClick={() => onPhoto(shot.file)}>
                Usa la foto
              </button>
            </div>
          </>
        ) : (
          <>
            {camera.status === 'unavailable' ? (
              <p className="access__error" role="alert">
                {camera.denied
                  ? 'SinfonIA non ha il permesso di usare la fotocamera: consentilo nelle impostazioni del telefono, oppure usa la fotocamera del telefono.'
                  : 'La fotocamera non è disponibile: chiudi le altre app che la usano, oppure usa la fotocamera del telefono.'}
              </p>
            ) : (
              <>
                <video
                  ref={video}
                  className="camera__view"
                  aria-label="Che cosa inquadra la fotocamera"
                  autoPlay
                  muted
                  playsInline
                  onLoadedData={() => setReady(true)}
                />
                {!ready && (
                  <p className="modal__note" role="status">
                    Accendo la fotocamera…
                  </p>
                )}
                {failed && (
                  <p className="access__error" role="alert">
                    La foto non è riuscita: riprova.
                  </p>
                )}
                <div className="camera__actions">
                  <button
                    type="button"
                    className="documenti-open"
                    disabled={!ready}
                    onClick={() => void shoot()}
                  >
                    Scatta
                  </button>
                </div>
              </>
            )}
            <label className="camera__phone">
              Usa la fotocamera del telefono
              <PhoneCamera onPhoto={onPhoto} />
            </label>
          </>
        )}
      </div>
    </ModalDialog>
  );
}

/** Ciò che si vede in questo momento, già dritto. */
async function frameOf(video: HTMLVideoElement): Promise<File | null> {
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext('2d');
  if (!context || !canvas.width || !canvas.height) return null;
  context.drawImage(video, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.9),
  );
  if (!blob) return null;
  // foto-2026-12-28-22-45-10.jpg, con l'ora del telefono.
  const when = new Date().toLocaleString('sv-SE').replace(/\D+/g, '-');
  return new File([blob], `foto-${when}.jpg`, { type: 'image/jpeg' });
}
