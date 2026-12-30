import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';

import { App } from './App';
import { CrashGuard } from './components/CrashGuard';
import { SessionProvider } from './session/session';
import './ui.css';

// Answers are kept only in memory and only while the session lasts (§6 of the frontend plan).
const queryClient = new QueryClient({
  defaultOptions: {
    // Without network it tries anyway and says so: by itself the library waits for it in silence.
    mutations: { networkMode: 'always' },
    queries: {
      networkMode: 'always',
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
});

// Cantiere 3 (item 45): installable on the phone. The worker keeps only the dashboard's own
// files, never answers of the API (web/public/sw.js); not in development, where Vite serves.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashGuard>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter basename="/app">
          <SessionProvider>
            <App />
          </SessionProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </CrashGuard>
  </StrictMode>,
);
