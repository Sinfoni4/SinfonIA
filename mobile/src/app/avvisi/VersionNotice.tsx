import { useState } from 'react';

import { useNewVersion } from './version';

import './avvisi.css';

/** Decide la persona quando aggiornare: ciò che sta scrivendo non si perde da solo. */
export function VersionNotice({
  reload = () => window.location.reload(),
}: {
  reload?: () => void;
}) {
  const ready = useNewVersion();
  const [later, setLater] = useState(false);
  return (
    // La regione c'è sempre: così il lettore di schermo annuncia l'avviso quando arriva.
    <div role="status">
      {ready && !later && (
        <div className="version-notice">
          <p>C&apos;è una nuova versione. Quello che non hai salvato si perde.</p>
          <div className="version-notice__actions">
            <button type="button" onClick={reload}>
              Aggiorna
            </button>
            <button type="button" className="version-notice__later" onClick={() => setLater(true)}>
              Più tardi
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
