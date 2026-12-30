import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';

import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';

import { ApiError } from './api/http';
import { App } from './app/App';
import { CrashPage } from './app/avvisi/CrashPage';
import { VersionNotice } from './app/avvisi/VersionNotice';
import { listenForInstall } from './features/account/install';
import './index.css';
import './design-system/shell.css';
import './design-system/header.css';
import { SessionProvider } from './session/session';

const queryClient = new QueryClient({
  defaultOptions: {
    // Senza rete si prova lo stesso, e si dice: di suo la libreria aspetterebbe la rete in silenzio.
    mutations: { networkMode: 'always' },
    queries: {
      networkMode: 'always',
      // Un rifiuto del server resta un rifiuto: si riprova solo se non ha risposto.
      retry: (failures, err) => failures < 1 && !(err instanceof ApiError && err.status !== 0),
      // L'app installata resta aperta per ore: tornando si rilegge ciò che è vecchio.
      refetchOnWindowFocus: true,
      staleTime: 30_000,
    },
  },
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
      .catch(() => undefined);
  });
}

listenForInstall();

const router = createBrowserRouter(
  [
    {
      path: '*',
      element: (
        <SessionProvider>
          <App />
          <VersionNotice />
        </SessionProvider>
      ),
      // Senza, il router mostra la sua pagina di errore, in inglese.
      errorElement: <CrashPage />,
    },
  ],
  // Con la barra finale: «/m» da solo è fuori dall'area dell'app installata.
  { basename: import.meta.env.BASE_URL },
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
