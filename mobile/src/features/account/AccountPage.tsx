import { useState } from 'react';
import { useNavigate } from 'react-router';

import { describeError } from '@/api/http';
import { OrganizationList } from '@/features/accesso/OrganizationList';
import { OrganizationHeader } from '@/features/aspetto/OrganizationHeader';
import { useMe, useSession } from '@/session/session';

/** Chi è entrato, in quale organizzazione lavora, e l'uscita. */
export function AccountPage() {
  const me = useMe();
  const { logout } = useSession();
  const modules = me.current.sectorFeatures ?? [];
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const exit = async () => {
    setBusy(true);
    setError(null);
    try {
      await logout();
      void navigate('/', { replace: true });
    } catch (err: unknown) {
      setError(`Non sei ancora uscito. ${describeError(err)}`);
      setBusy(false);
    }
  };

  return (
    <main className="account">
      <OrganizationHeader />
      <h1>Il tuo account</h1>
      {me.email && <p className="account__email">{me.email}</p>}
      <h2>{me.organizations.length > 1 ? 'Le tue organizzazioni' : 'La tua organizzazione'}</h2>
      <OrganizationList organizations={me.organizations} currentOrgId={me.current.orgId} />
      {modules.length > 0 && (
        <>
          <h2>Moduli attivi</h2>
          <ul className="account__modules">
            {modules.map((m) => (
              <li key={m.id}>
                {m.label}
                <span>
                  {[
                    ...(m.dashboard ? ['dashboard'] : []),
                    ...(m.miniApp ? ['Mini App di Telegram'] : []),
                  ].join(' e ')}
                </span>
              </li>
            ))}
          </ul>
          <p className="account__note">Si usano da dove è scritto accanto, non da questa app.</p>
        </>
      )}
      <button
        type="button"
        className="access__secondary account__exit"
        disabled={busy}
        onClick={() => void exit()}
      >
        Esci
      </button>
      {error && (
        <p className="access__error" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
