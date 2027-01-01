import { Navigate, Route, Routes, useLocation } from 'react-router';

import { Layout } from './components/Layout';
import { MiniApp } from './miniapp/MiniApp';
import { ActivityPage, AssistantUsagePage } from './pages/ActivityPage';
import { ArchivePage, DelegatedArchivePage } from './pages/ArchivePage';
import { AssistancePage } from './pages/AssistancePage';
import { AssistedPage } from './pages/AssistedPage';
import { BoardPage } from './pages/BoardPage';
import {
  CallsPage,
  DelegatedCallsPage,
  ManagedCallPage,
  ManagedCallsPage,
} from './pages/CallsPages';
import { ChooseOrganizationPage } from './pages/ChooseOrganizationPage';
import { CollectedPage } from './pages/CollectedPage';
import {
  CommunicationsInboxPage,
  ReceivedCommunicationPage,
  SentCommunicationPage,
  SentCommunicationsPage,
} from './pages/CommunicationsPages';
import { CompanyAccessPage } from './pages/CompanyAccessPage';
import { CompanyProfilePage, DelegatedProfilePage } from './pages/CompanyProfilePage';
import { DeadlinesPage } from './pages/DeadlinesPage';
import {
  DelegatedPracticeDetailPage,
  DelegatedPracticesPage,
  DelegationsPage,
} from './pages/DelegationPages';
import { EquipmentPage } from './pages/EquipmentPage';
import { DelegatedExcisePage, ExcisePage } from './pages/ExcisePage';
import { ExportPage } from './pages/ExportPage';
import { DelegatedFoodSafetyPage, FoodSafetyPage } from './pages/FoodSafetyPage';
import { CompanyApplicationPage, DelegatedApplicationPage } from './pages/GrantApplicationPages';
import { HomePage } from './pages/HomePage';
import { InvitationPage } from './pages/InvitationPage';
import { DelegatedLandPage, LandPage } from './pages/LandPage';
import { LoginPage } from './pages/LoginPage';
import { MemberCardPage } from './pages/MemberCardPage';
import { MemberModulesPage } from './pages/MemberModulesPage';
import { DelegatedModuleCatalogPage, ModuleCatalogPage } from './pages/ModuleCatalogPage';
import {
  ImportCompaniesPage,
  MembershipsPage,
  NetworkMembersPage,
  NetworkStatsPage,
} from './pages/NetworkPages';
import { NewPracticePage } from './pages/NewPracticePage';
import { DelegatedPacPage, PacPage } from './pages/PacPage';
import { PeoplePage } from './pages/PeoplePage';
import { PhonePage } from './pages/PhonePage';
import { PlatformFactorPage } from './pages/PlatformFactorPage';
import { PlatformApp } from './pages/PlatformPages';
import { PracticeDetailPage } from './pages/PracticeDetailPage';
import { PracticesPage } from './pages/PracticesPage';
import { ProductsPage } from './pages/ProductsPage';
import { ProfilePage } from './pages/ProfilePage';
import { RequestsPage } from './pages/RequestsPage';
import { ReviewPage } from './pages/ReviewPage';
import { DelegatedRegisterPage, SectorFeaturePage } from './pages/SectorFeaturePage';
import { SettingsPage } from './pages/SettingsPage';
import { UnreachablePage } from './pages/UnreachablePage';
import { UploadLinkPage } from './pages/UploadLinkPage';
import { OrganizationUsagePage } from './pages/UsagePages';
import { DelegatedWastePage, WastePage } from './pages/WastePage';
import { DelegatedWineryPage, WineryPage } from './pages/WineryPage';
import { WorkDashboardPage } from './pages/WorkDashboardPage';
import { useSession } from './session/session';

/** The pages follow the session: login, choice of the organization, then the dashboard. */
/** Fase 7A-1: the calls a network or a CAA publishes. */
const ORG_CALLS = { base: '/bandi-pubblicati', apiPrefix: '/managed-calls', platform: false };

export function App() {
  const { state } = useSession();
  const { pathname } = useLocation();

  // Telegram Mini App: its own screens and its own login (the data Telegram signs).
  if (pathname === '/tg' || pathname.startsWith('/tg/')) return <MiniApp />;
  // Fase b: the page of an upload link, for people with no account (and no session to wait for).
  if (pathname === '/carica') return <UploadLinkPage />;

  if (state.status === 'loading') {
    return (
      <main className="auth" aria-busy="true">
        <p className="muted">Caricamento…</p>
      </main>
    );
  }
  // The link of an invitation email works whether or not someone is logged in (P9).
  if (pathname === '/invito') return <InvitationPage />;
  if (state.status === 'anonymous') return <LoginPage notice={state.notice} />;
  if (state.status === 'unreachable') return <UnreachablePage retry={state.retry} />;
  if (state.status === 'choosing') {
    return <ChooseOrganizationPage organizations={state.organizations} platform={state.platform} />;
  }
  if (state.status === 'factor') {
    return <PlatformFactorPage setup={state.setup} back={state.back} />;
  }
  if (state.status === 'platform') return <PlatformApp admin={state.admin} />;

  const { me } = state;
  return (
    <Routes>
      <Route element={<Layout me={me} />}>
        <Route index element={<HomePage me={me} />} />
        <Route path="pratiche" element={<PracticesPage me={me} />} />
        <Route path="bacheca" element={<BoardPage me={me} />} />
        <Route path="rete" element={<NetworkMembersPage me={me} />} />
        <Route path="rete/statistiche" element={<NetworkStatsPage me={me} />} />
        <Route path="adesioni" element={<MembershipsPage me={me} />} />
        <Route path="comunicazioni" element={<CommunicationsInboxPage me={me} />} />
        <Route path="comunicazioni/inviate" element={<SentCommunicationsPage me={me} />} />
        <Route path="comunicazioni/inviate/:id" element={<SentCommunicationPage me={me} />} />
        <Route path="comunicazioni/:id" element={<ReceivedCommunicationPage me={me} />} />
        <Route path="deleghe" element={<DelegationsPage me={me} />} />
        <Route path="aziende-assistite" element={<AssistedPage />} />
        {/* M10e-1: what the people of the organization entered, and what is missing. */}
        <Route path="dati-raccolti" element={<CollectedPage me={me} />} />
        <Route path="lavoro-aziende" element={<WorkDashboardPage me={me} />} />
        <Route path="deleghe/:grantId" element={<DelegatedPracticesPage />} />
        <Route path="deleghe/:grantId/profilo" element={<DelegatedProfilePage />} />
        <Route path="deleghe/:grantId/moduli" element={<DelegatedModuleCatalogPage />} />
        <Route path="deleghe/:grantId/archivio" element={<DelegatedArchivePage />} />
        <Route path="deleghe/:grantId/terreni" element={<DelegatedLandPage />} />
        <Route path="terreni" element={<LandPage me={me} />} />
        <Route path="deleghe/:grantId/campagne-pac" element={<DelegatedPacPage />} />
        <Route path="campagne-pac" element={<PacPage me={me} />} />
        {/* Fase 7A-1: the calls for grants. */}
        <Route path="bandi" element={<CallsPage me={me} />} />
        {/* Fase 7B-1: waste and RENTRI. */}
        <Route path="rifiuti" element={<WastePage me={me} />} />
        <Route path="bandi/domande/:applicationId" element={<CompanyApplicationPage me={me} />} />
        <Route path="deleghe/:grantId/bandi" element={<DelegatedCallsPage />} />
        <Route path="deleghe/:grantId/rifiuti" element={<DelegatedWastePage me={me} />} />
        {/* Fase 7C-1: food safety and self-control (HACCP). */}
        <Route path="haccp" element={<FoodSafetyPage me={me} />} />
        <Route path="deleghe/:grantId/haccp" element={<DelegatedFoodSafetyPage me={me} />} />
        {/* Fase 7D-1: the cellar. */}
        <Route path="cantina" element={<WineryPage me={me} />} />
        <Route path="deleghe/:grantId/cantina" element={<DelegatedWineryPage me={me} />} />
        <Route path="rimborso-accise" element={<ExcisePage me={me} />} />
        <Route path="deleghe/:grantId/rimborso-accise" element={<DelegatedExcisePage />} />
        <Route
          path="deleghe/:grantId/domande/:applicationId"
          element={<DelegatedApplicationPage />}
        />
        <Route path="bandi-pubblicati" element={<ManagedCallsPage {...ORG_CALLS} />} />
        <Route path="bandi-pubblicati/:callId" element={<ManagedCallPage {...ORG_CALLS} />} />
        <Route path="prodotti" element={<ProductsPage me={me} />} />
        <Route path="attrezzature" element={<EquipmentPage me={me} />} />
        <Route path="deleghe/:grantId/archivio/:documentId" element={<DelegatedArchivePage />} />
        <Route
          path="deleghe/:grantId/registri/:featureId"
          element={<DelegatedRegisterPage me={me} />}
        />
        <Route
          path="deleghe/:grantId/pratiche/:practiceId"
          element={<DelegatedPracticeDetailPage />}
        />
        <Route path="pratiche/nuova" element={<NewPracticePage me={me} />} />
        <Route path="pratiche/:id" element={<PracticeDetailPage me={me} />} />
        <Route path="scadenze" element={<DeadlinesPage me={me} />} />
        <Route path="verifica" element={<ReviewPage me={me} />} />
        <Route path="richieste" element={<RequestsPage me={me} />} />
        <Route path="accesso-sinfonia" element={<CompanyAccessPage me={me} />} />
        <Route path="assistenza" element={<AssistancePage me={me} />} />
        <Route path="export" element={<ExportPage me={me} />} />
        <Route path="persone" element={<PeoplePage me={me} />} />
        <Route path="persone/:userId" element={<MemberCardPage me={me} />} />
        <Route path="attivita" element={<ActivityPage me={me} />} />
        <Route path="attivita/assistente" element={<AssistantUsagePage me={me} />} />
        <Route path="attivita/consumi" element={<OrganizationUsagePage me={me} />} />
        <Route path="settore/:featureId" element={<SectorFeaturePage me={me} />} />
        <Route path="impostazioni" element={<SettingsPage me={me} />} />
        <Route path="profilo-aziendale" element={<CompanyProfilePage me={me} />} />
        <Route path="moduli-agricoli" element={<ModuleCatalogPage me={me} />} />
        <Route path="moduli-aziende" element={<MemberModulesPage me={me} />} />
        <Route path="import-aziende" element={<ImportCompaniesPage me={me} />} />
        <Route path="archivio" element={<ArchivePage me={me} />} />
        <Route path="archivio/:documentId" element={<ArchivePage me={me} />} />
        {/* M11-2: how to get SinfonIA Mobile, where the server has it. */}
        {me.mobileApp && <Route path="telefono" element={<PhonePage />} />}
        <Route path="profilo" element={<ProfilePage me={me} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
