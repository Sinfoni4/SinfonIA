import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';

import { DemoHomePage } from './DemoHomePage';

import { AppShell } from '@/app/shell/AppShell';
import { ActivityPage } from '@/features/attivita/ActivityPage';
import { PlaceholderPage } from '@/features/placeholders/PlaceholderPage';

function renderApp(path = '/') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<DemoHomePage />} />
            <Route path="attivita" element={<ActivityPage />} />
            <Route
              path="parla"
              element={<PlaceholderPage title="Parla" description="In preparazione." />}
            />
            <Route
              path="assistente"
              element={<PlaceholderPage title="Assistente" description="In preparazione." />}
            />
            <Route
              path="documenti"
              element={<PlaceholderPage title="Documenti" description="In preparazione." />}
            />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Home M1', () => {
  it('mostra organizzazione fittizia, logo e quattro reminder', async () => {
    renderApp();

    expect(await screen.findByRole('heading', { name: 'Cooperativa Esempio' })).toBeInTheDocument();
    expect(screen.getByText('Organizzazione attiva')).toBeInTheDocument();
    expect(screen.getByText('SinfonIA')).toBeInTheDocument();
    expect(screen.getByText('Parla con SinfonIA')).toBeInTheDocument();
    expect(screen.getByText('2 bozze da verificare')).toBeInTheDocument();
    expect(screen.getByText('Scadenze di oggi')).toBeInTheDocument();
    expect(screen.getByText('Attività programmate')).toBeInTheDocument();
    expect(screen.getByText('Documenti da firmare')).toBeInTheDocument();
    expect(screen.queryByText(/Terre FVG/i)).not.toBeInTheDocument();
  });

  it('naviga tra le cinque sezioni', async () => {
    const user = userEvent.setup();
    renderApp();

    await screen.findByRole('heading', { name: 'Cooperativa Esempio' });
    await user.click(screen.getByRole('link', { name: 'Attività' }));
    expect(await screen.findByRole('heading', { name: 'Attività' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Parla' }));
    expect(screen.getByRole('heading', { name: 'Parla' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Assistente' }));
    expect(screen.getByRole('heading', { name: 'Assistente' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Documenti' }));
    expect(screen.getByRole('heading', { name: 'Documenti' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByRole('heading', { name: 'Cooperativa Esempio' })).toBeInTheDocument();
  });
});
