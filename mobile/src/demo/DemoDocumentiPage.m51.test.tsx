import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { DemoDocumentiPage } from './DemoDocumentiPage';
import { countDocuments } from './documentiQuery';

import { DOCUMENTI_FIXTURES } from '@/api/mock/documenti-fixtures';
import { AppShell } from '@/app/shell/AppShell';

function renderDocumenti() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/documenti']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="documenti" element={<DemoDocumentiPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Documenti M5.1', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('mostra l’elenco Documenti', async () => {
    renderDocumenti();

    expect(await screen.findByRole('heading', { name: 'Documenti' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Elenco pratiche' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Apri dettaglio' })).toHaveLength(3);
  });

  it('applica il filtro Mancanti', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.click(screen.getByRole('button', { name: 'Mancanti' }));

    expect(screen.getByRole('button', { name: 'Mancanti' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: /Allegato integrativo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dichiarazione integrativa/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Aggiornamento documentale' }),
    ).not.toBeInTheDocument();
  });

  it('applica il filtro Da verificare', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.click(screen.getByRole('button', { name: 'Da verificare' }));

    expect(screen.getByRole('button', { name: 'Da verificare' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: /Attestazione interna/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Conferma finale/ })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Documento identificativo/ }),
    ).not.toBeInTheDocument();
  });

  it('apre il dettaglio dalla lista filtrata e torna conservando il filtro', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.click(screen.getByRole('button', { name: 'Mancanti' }));
    await user.click(screen.getAllByRole('button', { name: 'Apri dettaglio' })[0]);

    expect(
      screen.getByRole('region', { name: 'Dettaglio pratica dimostrativa' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Fascicolo organizzativo' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: "Torna all'elenco" }));

    expect(screen.getByRole('button', { name: 'Mancanti' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('heading', { name: 'Fascicolo organizzativo' })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Aggiornamento documentale' }),
    ).not.toBeInTheDocument();
  });

  it('rende raggiungibili e attivabili le azioni finali', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    const lastOpen = screen.getAllByRole('button', { name: 'Apri dettaglio' }).at(-1)!;
    lastOpen.focus();
    expect(lastOpen).toHaveFocus();
    expect(lastOpen).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Da verificare' }));
    const filteredLastOpen = screen.getAllByRole('button', { name: 'Apri dettaglio' }).at(-1)!;
    filteredLastOpen.focus();
    expect(filteredLastOpen).toHaveFocus();

    await user.click(filteredLastOpen);
    const back = screen.getByRole('button', { name: "Torna all'elenco" });
    back.focus();
    expect(back).toHaveFocus();
    expect(back).toBeEnabled();
  });

  it('naviga da pratica a documento e torna alla pratica', async () => {
    const user = userEvent.setup();
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    await user.click(screen.getAllByRole('button', { name: 'Apri dettaglio' })[0]);
    await user.click(screen.getByRole('button', { name: /Documento identificativo/ }));

    expect(
      screen.getByRole('region', { name: 'Dettaglio documento dimostrativo' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Torna alla pratica' }));

    expect(
      screen.getByRole('region', { name: 'Dettaglio pratica dimostrativa' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Checklist documentale' })).toBeInTheDocument();
  });

  it('mantiene invariati conteggi e fixture dimostrative', async () => {
    renderDocumenti();
    await screen.findByRole('heading', { name: 'Documenti' });

    expect(countDocuments(DOCUMENTI_FIXTURES)).toEqual({
      present: 4,
      missing: 2,
      review: 3,
      total: 9,
    });
    expect(DOCUMENTI_FIXTURES.map((practice) => practice.reference)).toEqual([
      'DEMO-DOC-001',
      'DEMO-DOC-002',
      'DEMO-DOC-003',
    ]);

    const summary = screen.getByRole('region', { name: 'Riepilogo documentale' });
    expect(summary).toHaveTextContent('4');
    expect(summary).toHaveTextContent('2');
    expect(summary).toHaveTextContent('3');
  });
});
