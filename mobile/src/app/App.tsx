import { useEffect } from 'react';
import {
  Navigate,
  NavigationType,
  Route,
  Routes,
  useLocation,
  useNavigationType,
} from 'react-router';

import { AppShell } from './shell/AppShell';

import { featureOn } from '@/api/http';
import { ChooseOrganizationPage } from '@/features/accesso/ChooseOrganizationPage';
import { LoginPage } from '@/features/accesso/LoginPage';
import { UnreachablePage } from '@/features/accesso/UnreachablePage';
import { AccountPage } from '@/features/account/AccountPage';
import { OrganizationColors } from '@/features/aspetto/OrganizationColors';
import { AssistentePage } from '@/features/assistente/AssistentePage';
import { ChatProvider } from '@/features/assistente/chat';
import { AttivitaPage } from '@/features/attivita/AttivitaPage';
import { DocumentiPage } from '@/features/documenti/DocumentiPage';
import { HomePage } from '@/features/home/HomePage';
import { EntryPage } from '@/features/moduli/EntryPage';
import { NewEntryPage } from '@/features/moduli/NewEntryPage';
import { RegisterPage } from '@/features/moduli/RegisterPage';
import { SpeakPage } from '@/features/parla/SpeakPage';
import { PraticaPage } from '@/features/pratica/PraticaPage';
import { useSession } from '@/session/session';

/**
 * L'app vera, pubblicata sotto /m/: mai dati finti (tests/mobile-m8.live.test.ts). Le
 * versioni dimostrative stanno in src/demo.
 */
export function App() {
  const { state } = useSession();
  const { pathname } = useLocation();
  const navigation = useNavigationType();
  // Una pagina nuova si apre dall'inizio; tornando indietro il browser ritrova il punto.
  useEffect(() => {
    if (navigation !== NavigationType.Pop) window.scrollTo(0, 0);
  }, [pathname, navigation]);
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
  // L'assistente spento per l'organizzazione non ha pagine: un indirizzo salvato porta alla Home.
  const assistant = featureOn(state.me, 'ai_chat');
  return (
    // La conversazione resta passando da una sezione all'altra; un'altra organizzazione ricomincia.
    <ChatProvider key={state.me.current.orgId}>
      <OrganizationColors />
      <Routes>
        <Route element={<AppShell off={state.me.current.disabledFeatures} />}>
          <Route index element={<HomePage />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="attivita" element={<AttivitaPage />} />
          {assistant && <Route path="parla" element={<SpeakPage />} />}
          {assistant && <Route path="assistente" element={<AssistentePage />} />}
          <Route path="documenti" element={<DocumentiPage />} />
          <Route path="pratiche/:id" element={<PraticaPage />} />
          <Route path="moduli/:feature" element={<RegisterPage />} />
          <Route path="moduli/:feature/nuova" element={<NewEntryPage />} />
          <Route path="moduli/:feature/:id" element={<EntryPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </ChatProvider>
  );
}
