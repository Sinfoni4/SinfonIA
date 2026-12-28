import { useState } from 'react';

import { QrCode } from './UploadLinks';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** Where the server publishes SinfonIA Mobile (MOBILE_BASE). */
export const phoneAppAddress = () => `${window.location.origin}/m/`;

/** M11-2 (docs/mobile/PIANO_M11.md, scelta 3a): how to get SinfonIA on one's own phone. */
export function PhonePage() {
  const address = phoneAppAddress();
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied('Indirizzo copiato.');
    } catch {
      setCopied('Non riesco a copiarlo: selezionalo e copialo a mano.');
    }
  };
  return (
    <>
      <h1>SinfonIA sul telefono</h1>
      <p>
        L&apos;app per lavorare dal telefono: attività, documenti, registri e assistente. Si entra
        con la stessa email della dashboard e non serve nessuno store.
      </p>
      <section className="card flex flex-col gap-4" aria-labelledby="phone-open">
        <h2 id="phone-open" className="m-0 text-lg font-semibold">
          1. Aprila dal telefono
        </h2>
        <div className="flex flex-wrap items-center gap-6">
          <QrCode value={address} label="QR per aprire SinfonIA sul telefono" />
          <div className="flex min-w-0 flex-1 basis-60 flex-col gap-3">
            <p className="m-0">
              Inquadra il codice con la fotocamera, oppure scrivi l&apos;indirizzo nel browser del
              telefono.
            </p>
            <Input readOnly value={address} aria-label="Indirizzo di SinfonIA sul telefono" />
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={() => void copy()}>
                Copia l&apos;indirizzo
              </Button>
              <Button asChild>
                <a href={address}>Aprila su questo dispositivo</a>
              </Button>
            </div>
            <span role="status">{copied}</span>
          </div>
        </div>
      </section>
      <section className="card" aria-labelledby="phone-install">
        <h2 id="phone-install" className="m-0 text-lg font-semibold">
          2. Mettila tra le app
        </h2>
        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <h3>iPhone e iPad</h3>
            <ol className="list-decimal pl-5">
              <li>Apri l&apos;indirizzo con Safari.</li>
              <li>Tocca «Condividi», il quadrato con la freccia in su.</li>
              <li>Scegli «Aggiungi alla schermata Home» e poi «Aggiungi».</li>
            </ol>
          </div>
          <div>
            <h3>Android</h3>
            <ol className="list-decimal pl-5">
              <li>Apri l&apos;indirizzo con Chrome.</li>
              <li>Tocca il menu con i tre puntini, in alto a destra.</li>
              <li>Scegli «Aggiungi a schermata Home» oppure «Installa app».</li>
            </ol>
          </div>
        </div>
        <p className="muted">
          La prima volta che apri l&apos;app installata può chiederti di nuovo il codice via email.
        </p>
      </section>
    </>
  );
}
