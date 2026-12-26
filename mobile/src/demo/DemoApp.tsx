import { Navigate, Route, Routes } from 'react-router';

import { DemoHomePage } from './DemoHomePage';

import { AppShell } from '@/app/shell/AppShell';
import { AssistentePage } from '@/features/assistente/AssistentePage';
import { ActivityPage } from '@/features/attivita/ActivityPage';
import { DocumentiPage } from '@/features/documenti/DocumentiPage';
import { SpeakPage } from '@/features/parla/SpeakPage';

/** Le presentazioni: dati finti, nessun accesso, mai collegata al server. */
export function DemoApp() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<DemoHomePage />} />
        <Route path="attivita" element={<ActivityPage />} />
        <Route path="parla" element={<SpeakPage />} />
        <Route path="assistente" element={<AssistentePage />} />
        <Route path="documenti" element={<DocumentiPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
