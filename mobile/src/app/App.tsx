import { Navigate, Route, Routes } from 'react-router';

import { AppShell } from './shell/AppShell';

import { AssistentePage } from '@/features/assistente/AssistentePage';
import { ActivityPage } from '@/features/attivita/ActivityPage';
import { DocumentiPage } from '@/features/documenti/DocumentiPage';
import { HomePage } from '@/features/home/HomePage';
import { SpeakPage } from '@/features/parla/SpeakPage';

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<HomePage />} />
        <Route path="attivita" element={<ActivityPage />} />
        <Route path="parla" element={<SpeakPage />} />
        <Route path="assistente" element={<AssistentePage />} />
        <Route path="documenti" element={<DocumentiPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
