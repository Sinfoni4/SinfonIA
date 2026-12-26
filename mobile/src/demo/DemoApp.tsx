import { Navigate, Route, Routes } from 'react-router';

import { DemoHomePage } from './DemoHomePage';

import { AppShell } from '@/app/shell/AppShell';
import { DemoActivityPage } from '@/demo/DemoActivityPage';
import { DemoAssistentePage } from '@/demo/DemoAssistentePage';
import { DemoDocumentiPage } from '@/demo/DemoDocumentiPage';
import { DemoSpeakPage } from '@/demo/DemoSpeakPage';

/** Le presentazioni: dati finti, nessun accesso, mai collegata al server. */
export function DemoApp() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<DemoHomePage />} />
        <Route path="attivita" element={<DemoActivityPage />} />
        <Route path="parla" element={<DemoSpeakPage />} />
        <Route path="assistente" element={<DemoAssistentePage />} />
        <Route path="documenti" element={<DemoDocumentiPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
