import { useState } from 'react';

import { isApple, isInstalled, useInstallPrompt } from './install';

/** «Installa sul telefono» (M11-2): il pulsante dove c'è, altrimenti i passi per questo telefono. */
export function InstallApp() {
  const install = useInstallPrompt();
  const [installed] = useState(isInstalled);
  if (installed) return null;
  return (
    <section aria-labelledby="installa-titolo">
      <h2 id="installa-titolo">Installa sul telefono</h2>
      <p className="account__note">
        SinfonIA si apre come le altre app, a schermo intero. Non occupa quasi spazio e non serve
        nessuno store.
      </p>
      {install ? (
        <button type="button" className="access__primary" onClick={() => void install()}>
          Installa
        </button>
      ) : isApple() ? (
        <ol className="account__steps">
          <li>Apri questa pagina con Safari.</li>
          <li>Tocca «Condividi», il quadrato con la freccia in su.</li>
          <li>Scegli «Aggiungi alla schermata Home» e poi «Aggiungi».</li>
        </ol>
      ) : (
        <ol className="account__steps">
          <li>Apri questa pagina con Chrome.</li>
          <li>Tocca il menu con i tre puntini, in alto a destra.</li>
          <li>Scegli «Aggiungi a schermata Home» oppure «Installa app».</li>
        </ol>
      )}
    </section>
  );
}
