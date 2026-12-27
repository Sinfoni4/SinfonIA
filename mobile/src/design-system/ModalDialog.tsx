import { useLayoutEffect, useRef, type ReactNode } from 'react';

import './dialog.css';

/**
 * Un pannello sopra la pagina, con l'elemento del browser: il fuoco resta dentro, il resto non si
 * tocca, Esc e «indietro» lo chiudono e il fuoco torna dov'era.
 */
export function ModalDialog({
  labelledBy,
  variant,
  locked = false,
  onClose,
  children,
}: {
  labelledBy: string;
  variant: 'full' | 'sheet';
  /** Mentre un invio è in corso non si chiude per sbaglio. */
  locked?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal modal--${variant}`}
      aria-labelledby={labelledBy}
      onCancel={(event) => {
        // Anche chi rinuncia a scegliere un file manda «cancel»: quello non chiude il pannello.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!locked) onClose();
      }}
      onClose={(event) => {
        // Il browser può chiuderlo da solo (secondo «indietro» di seguito).
        if (event.target === event.currentTarget && !event.currentTarget.open) onClose();
      }}
    >
      {children}
    </dialog>
  );
}
