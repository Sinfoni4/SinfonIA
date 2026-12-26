import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { DemoDocumentiPage } from './DemoDocumentiPage';

import { AppShell } from '@/app/shell/AppShell';
import { DemoActivityPage } from '@/demo/DemoActivityPage';
import { DemoHomePage } from '@/demo/DemoHomePage';
import { AssistentePage } from '@/features/assistente/AssistentePage';
import { SpeakPage } from '@/features/parla/SpeakPage';

function renderDocumenti(path = '/documenti') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<DemoHomePage />} />
            <Route path="attivita" element={<DemoActivityPage />} />
            <Route path="parla" element={<SpeakPage />} />
            <Route path="assistente" element={<AssistentePage />} />
            <Route path="documenti" element={<DemoDocumentiPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Documenti M5', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('mostra la schermata Documenti e le tre pratiche mock', async () => {
    renderDocumenti();

    expect(await screen.findByRole('heading', { name: 'Documenti' })).toBeInTheDocument();
    expect(screen.getByText('Pratiche, checklist e documenti')).toBeInTheDocument();
    expect(screen.getByText('Cooperativa Esempio')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Fascicolo organizzativo' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Verifica periodica' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Aggiornamento documentale' })).toBeInTheDocument();
    expect(screen.getByText(/DEMO-DOC-001/)).toBeInTheDocument();
  });

  it('mostra i conteggi derivati dai documenti mock', async () => {
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    const summary = screen.getByRole('region', { name: 'Riepilogo documentale' });
    expect(summary).toHaveTextContent('4');
    expect(summary).toHaveTextContent('Presenti');
    expect(summary).toHaveTextContent('2');
    expect(summary).toHaveTextContent('Mancanti');
    expect(summary).toHaveTextContent('3');
    expect(summary).toHaveTextContent('Da verificare');
  });

  it('cerca per titolo pratica, riferimento e titolo documento', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });
    const search = screen.getByPlaceholderText('Cerca pratiche o documenti');

    await user.type(search, 'Fascicolo organizzativo');
    expect(screen.getByRole('heading', { name: 'Fascicolo organizzativo' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Verifica periodica' })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'DEMO-DOC-002');
    expect(screen.getByRole('heading', { name: 'Verifica periodica' })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Fascicolo organizzativo' }),
    ).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'Scheda di controllo');
    expect(screen.getByRole('heading', { name: 'Verifica periodica' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Scheda di controllo/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Verbale di verifica/ })).not.toBeInTheDocument();
  });

  it('mostra uno stato vuoto quando la ricerca non produce risultati', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.type(
      screen.getByPlaceholderText('Cerca pratiche o documenti'),
      'protocollo inesistente',
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Nessuna pratica o documento corrisponde alla ricerca.',
    );
  });

  it('filtra i documenti presenti, mancanti e da verificare', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.click(screen.getByRole('button', { name: 'Presenti' }));
    expect(screen.getByRole('button', { name: /Documento identificativo/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Allegato integrativo/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mancanti' }));
    expect(screen.getByRole('button', { name: /Allegato integrativo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dichiarazione integrativa/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Aggiornamento documentale' }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Da verificare' }));
    expect(screen.getByRole('button', { name: /Attestazione interna/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Conferma finale/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Documento identificativo/ }),
    ).not.toBeInTheDocument();
  });

  it('combina ricerca e filtro', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.type(screen.getByPlaceholderText('Cerca pratiche o documenti'), 'Fascicolo');
    await user.click(screen.getByRole('button', { name: 'Mancanti' }));

    expect(screen.getByRole('heading', { name: 'Fascicolo organizzativo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Allegato integrativo/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Documento identificativo/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Verifica periodica' })).not.toBeInTheDocument();
  });

  it('apre il dettaglio, mostra la checklist e torna all’elenco conservando ricerca e filtro', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.type(screen.getByPlaceholderText('Cerca pratiche o documenti'), 'Verifica');
    await user.click(screen.getByRole('button', { name: 'Mancanti' }));
    await user.click(screen.getAllByRole('button', { name: 'Apri dettaglio' })[0]);

    expect(
      screen.getByRole('region', { name: 'Dettaglio pratica dimostrativa' }),
    ).toBeInTheDocument();
    const detailSummary = screen.getByRole('region', { name: 'Riepilogo documentale' });
    expect(detailSummary).toHaveTextContent('1');
    expect(detailSummary).toHaveTextContent('Presenti');
    expect(detailSummary).toHaveTextContent('Mancanti');
    expect(detailSummary).toHaveTextContent('Da verificare');
    expect(screen.getByRole('heading', { name: 'Checklist documentale' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Verbale di verifica/ })).toBeInTheDocument();
    expect(screen.getByText('Mancante')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: "Torna all'elenco" }));

    expect(screen.getByPlaceholderText('Cerca pratiche o documenti')).toHaveValue('Verifica');
    expect(screen.getByRole('button', { name: 'Mancanti' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('heading', { name: 'Verifica periodica' })).toBeInTheDocument();
  });

  it('consulta i dettagli mock di un documento senza upload, download o persistenza', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.click(screen.getByRole('button', { name: /Documento identificativo/ }));

    expect(
      screen.getByRole('region', { name: 'Dettaglio documento dimostrativo' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Documento identificativo' })).toBeInTheDocument();
    expect(screen.getByText(/Pratica collegata: Fascicolo organizzativo/)).toBeInTheDocument();
    expect(screen.getByText('Categoria: Identità')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /carica|scarica|upload|download/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /carica|scarica|upload|download/i }),
    ).not.toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('naviga verso Documenti dalla barra principale', async () => {
    const user = userEvent.setup();
    renderDocumenti('/');

    expect(await screen.findByRole('heading', { name: 'Cooperativa Esempio' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Documenti' }));
    expect(await screen.findByRole('heading', { name: 'Documenti' })).toBeInTheDocument();
    expect(screen.getByText('Pratiche, checklist e documenti')).toBeInTheDocument();
  });
});
