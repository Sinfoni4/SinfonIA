import { Navigate, Route, Routes } from 'react-router';

import { AppShell } from './shell/AppShell';

import { ChooseOrganizationPage } from '@/features/accesso/ChooseOrganizationPage';
import { LoginPage } from '@/features/accesso/LoginPage';
import { UnreachablePage } from '@/features/accesso/UnreachablePage';
import { AccountPage } from '@/features/account/AccountPage';
import { HomePage } from '@/features/home/HomePage';
import { PlaceholderPage } from '@/features/placeholders/PlaceholderPage';
import { useSession } from '@/session/session';

const SOON = 'In preparazione: per ora usa la dashboard.';

/**
 * L'app vera, pubblicata sotto /m/: mai dati finti (tests/mobile-m8.live.test.ts). Attività e Documenti
 * arrivano con M9, Assistente e Parla con M10; le loro versioni dimostrative stanno in src/demo.
 */
export function App() {
  const { state } = useSession();
  if (state.status === 'loading') {
    return (
      <main className="placeholder" aria-busy="true">
        <p role="status">Caricamento…</p>
      </main>
    );
  }
  if (state.status === 'anonymous') return <LoginPage notice={state.notice} />;
  if (state.status === 'unreachable') return <UnreachablePage orgId={state.orgId} />;
  if (state.status === 'choosing') {
    return <ChooseOrganizationPage organizations={state.organizations} />;
  }
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<HomePage />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="attivita" element={<PlaceholderPage title="Attività" description={SOON} />} />
        <Route path="parla" element={<PlaceholderPage title="Parla" description={SOON} />} />
        <Route
          path="assistente"
          element={<PlaceholderPage title="Assistente" description={SOON} />}
        />
        <Route
          path="documenti"
          element={<PlaceholderPage title="Documenti" description={SOON} />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
