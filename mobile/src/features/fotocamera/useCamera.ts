import { useEffect, useState } from 'react';

export function canUseCamera(): boolean {
  return typeof navigator.mediaDevices?.getUserMedia === 'function';
}

export type CameraState =
  | { status: 'starting' }
  | { status: 'on'; stream: MediaStream }
  /** `denied`: la persona, o il telefono, non dà il permesso. */
  | { status: 'unavailable'; denied: boolean };

/** Basta per leggere un documento; il telefono dà la misura più vicina che ha. */
const WANTED: MediaStreamConstraints = {
  audio: false,
  video: { facingMode: 'environment', width: { ideal: 2560 }, height: { ideal: 1920 } },
};

/**
 * La fotocamera dietro il telefono, accesa solo finché serve: si spegne chiudendo, a foto scattata
 * o con l'app in secondo piano, e si riaccende tornando.
 */
export function useCamera(wanted: boolean): CameraState {
  const [state, setState] = useState<CameraState>({ status: 'starting' });
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', changed);
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);

  const on = wanted && visible;
  useEffect(() => {
    if (!on) return;
    let gone = false;
    let stream: MediaStream | null = null;
    const off = () => stream?.getTracks().forEach((track) => track.stop());
    setState({ status: 'starting' });
    navigator.mediaDevices.getUserMedia(WANTED).then(
      (media) => {
        stream = media;
        // Il permesso è arrivato dopo la chiusura: la fotocamera non resta accesa.
        if (gone) {
          off();
          return;
        }
        // Un'altra app se l'è presa.
        media.getVideoTracks()[0]?.addEventListener('ended', () => {
          if (!gone) setState({ status: 'unavailable', denied: false });
        });
        setState({ status: 'on', stream: media });
      },
      (err: unknown) => {
        if (gone) return;
        const denied = err instanceof Error && err.name === 'NotAllowedError';
        setState({ status: 'unavailable', denied });
      },
    );
    return () => {
      gone = true;
      off();
    };
  }, [on]);
  return state;
}
