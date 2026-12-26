import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { DemoAssistentePage } from './DemoAssistentePage';

import {
  ASSISTENTE_DEMO_NOTICE,
  ASSISTENTE_GENERIC_REPLY,
  ASSISTENTE_OPERATIONAL_REPLY,
  ASSISTENTE_WELCOME,
  QUICK_ACTION_REPLIES,
} from '@/api/mock/assistente-fixtures';
import { AppShell } from '@/app/shell/AppShell';
import { DemoActivityPage } from '@/demo/DemoActivityPage';
import { DemoDocumentiPage } from '@/demo/DemoDocumentiPage';
import { DemoHomePage } from '@/demo/DemoHomePage';
import { PlaceholderPage } from '@/demo/PlaceholderPage';
import { isNearConversationBottom } from '@/features/assistente/thread';

function renderAssistente(path = '/assistente') {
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
            <Route
              path="parla"
              element={<PlaceholderPage title="Parla" description="In preparazione." />}
            />
            <Route path="assistente" element={<DemoAssistentePage />} />
            <Route path="documenti" element={<DemoDocumentiPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Assistente M4', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('mostra il messaggio iniziale e la modalità dimostrativa', async () => {
    renderAssistente();

    expect(await screen.findByRole('heading', { name: 'Assistente' })).toBeInTheDocument();
    expect(screen.getByText(ASSISTENTE_WELCOME.content)).toBeInTheDocument();
    expect(screen.getByText(ASSISTENTE_DEMO_NOTICE)).toBeInTheDocument();
    expect(screen.getByText('Cooperativa Esempio')).toBeInTheDocument();
    expect(screen.queryByText(/ho consultato|dati reali aggiornati/i)).not.toBeInTheDocument();
  });

  it('mostra le quattro azioni rapide', async () => {
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    expect(screen.getByRole('button', { name: 'Le mie scadenze' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pratiche da seguire' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Documenti disponibili' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cosa posso fare?' })).toBeInTheDocument();
  });

  it('seleziona un’azione rapida e mostra la risposta mock corretta', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.click(screen.getByRole('button', { name: 'Le mie scadenze' }));

    expect(
      screen.getByText('Le mie scadenze', { selector: '.assistente__bubble p' }),
    ).toBeInTheDocument();
    expect(screen.getByText(QUICK_ACTION_REPLIES.deadlines.content)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Apri Attività' })).toBeInTheDocument();
  });

  it('invia un messaggio libero e risponde in modo generico se non riconosciuto', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.type(screen.getByLabelText('Messaggio'), 'Vorrei un riepilogo inventato');
    await user.click(screen.getByRole('button', { name: 'Invia' }));

    expect(screen.getByText('Vorrei un riepilogo inventato')).toBeInTheDocument();
    expect(screen.getByText(ASSISTENTE_GENERIC_REPLY)).toBeInTheDocument();
  });

  it('blocca i messaggi vuoti o composti solo da spazi', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    const send = screen.getByRole('button', { name: 'Invia' });
    expect(send).toBeDisabled();

    await user.type(screen.getByLabelText('Messaggio'), '   ');
    expect(send).toBeDisabled();
    await user.click(send);

    expect(screen.queryByText(ASSISTENTE_GENERIC_REPLY)).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('invia il messaggio con la tastiera', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.type(screen.getByLabelText('Messaggio'), 'Cosa posso fare?{Enter}');

    expect(screen.getByText(QUICK_ACTION_REPLIES.capabilities.content)).toBeInTheDocument();
    expect(screen.getByLabelText('Messaggio')).toHaveValue('');
  });

  it('azzera la conversazione e riparte dallo stato iniziale', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.click(screen.getByRole('button', { name: 'Pratiche da seguire' }));
    expect(screen.getByText(QUICK_ACTION_REPLIES.practices.content)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Azzera conversazione' }));

    expect(screen.getByText(ASSISTENTE_WELCOME.content)).toBeInTheDocument();
    expect(screen.queryByText(QUICK_ACTION_REPLIES.practices.content)).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('naviga verso Attività tramite la CTA della risposta', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.click(screen.getByRole('button', { name: 'Pratiche da seguire' }));
    await user.click(screen.getByRole('link', { name: 'Vai alle pratiche' }));

    expect(await screen.findByRole('heading', { name: 'Attività' })).toBeInTheDocument();
    expect(screen.getByText('Pratica di esempio 2027')).toBeInTheDocument();
  });

  it('non persiste la conversazione e non esegue azioni operative', async () => {
    const user = userEvent.setup();
    const view = renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.type(screen.getByLabelText('Messaggio'), 'crea una pratica');
    await user.click(screen.getByRole('button', { name: 'Invia' }));

    expect(screen.getByText(ASSISTENTE_OPERATIONAL_REPLY)).toBeInTheDocument();
    expect(
      screen.queryByText(/pratica creata|ho creato|operazione completata/i),
    ).not.toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    view.unmount();
    renderAssistente();
    expect(await screen.findByRole('heading', { name: 'Assistente' })).toBeInTheDocument();
    expect(screen.queryByText('crea una pratica')).not.toBeInTheDocument();
    expect(screen.getByText(ASSISTENTE_WELCOME.content)).toBeInTheDocument();
  });

  it('mantiene Documenti senza elenchi inventati', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.click(screen.getByRole('button', { name: 'Documenti disponibili' }));

    expect(screen.getByText(QUICK_ACTION_REPLIES.documents.content)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Apri Documenti' })).toBeInTheDocument();
    expect(screen.queryByText(/PDF|fattura|contratto reale/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/non è ancora stata implementata|non è ancora implementata/i),
    ).not.toBeInTheDocument();
  });

  it('naviga verso Documenti tramite la CTA della risposta', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.click(screen.getByRole('button', { name: 'Documenti disponibili' }));
    await user.click(screen.getByRole('link', { name: 'Apri Documenti' }));

    expect(await screen.findByRole('heading', { name: 'Documenti' })).toBeInTheDocument();
    expect(screen.getByText('Pratiche, checklist e documenti')).toBeInTheDocument();
  });
});

function mockThreadMetrics(
  thread: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(thread, 'scrollHeight', {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(thread, 'clientHeight', {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(thread, 'scrollTop', {
    configurable: true,
    get: () => metrics.scrollTop,
    set: (value: number) => {
      metrics.scrollTop = value;
    },
  });
}

describe('Assistente M4.1', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('invia con il pulsante compatto e ne espone il nome accessibile', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    const send = screen.getByRole('button', { name: 'Invia' });
    expect(send).toHaveAccessibleName('Invia');
    expect(send).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Azzera conversazione' })).toBeInTheDocument();
    expect(
      send.closest('form')?.contains(screen.getByRole('button', { name: 'Azzera conversazione' })),
    ).toBe(false);

    await user.type(screen.getByLabelText('Messaggio'), 'Vorrei un riepilogo inventato');
    await user.click(send);

    expect(screen.getByText('Vorrei un riepilogo inventato')).toBeInTheDocument();
    expect(screen.getByText(ASSISTENTE_GENERIC_REPLY)).toBeInTheDocument();
  });

  it('azzera dal controllo vicino al titolo anche dopo una conversazione lunga', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.click(screen.getByRole('button', { name: 'Le mie scadenze' }));
    await user.click(screen.getByRole('button', { name: 'Pratiche da seguire' }));
    await user.click(screen.getByRole('button', { name: 'Documenti disponibili' }));
    await user.click(screen.getByRole('button', { name: 'Cosa posso fare?' }));
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(5);

    await user.click(screen.getByRole('button', { name: 'Azzera conversazione' }));

    expect(screen.getByText(ASSISTENTE_WELCOME.content)).toBeInTheDocument();
    expect(screen.queryByText(QUICK_ACTION_REPLIES.deadlines.content)).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('riparte pulito tornando su Assistente e non duplica i messaggi', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.type(screen.getByLabelText('Messaggio'), 'Vorrei un riepilogo inventato');
    await user.click(screen.getByRole('button', { name: 'Invia' }));
    expect(screen.getAllByText('Vorrei un riepilogo inventato')).toHaveLength(1);
    expect(screen.getAllByText(ASSISTENTE_GENERIC_REPLY)).toHaveLength(1);

    await user.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByRole('heading', { name: 'Cooperativa Esempio' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Assistente' }));
    expect(await screen.findByRole('heading', { name: 'Assistente' })).toBeInTheDocument();
    expect(screen.getByText(ASSISTENTE_WELCOME.content)).toBeInTheDocument();
    expect(screen.queryByText('Vorrei un riepilogo inventato')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('riconosce quando la conversazione è vicina al fondo', () => {
    const thread = document.createElement('div');
    mockThreadMetrics(thread, { scrollHeight: 800, clientHeight: 200, scrollTop: 540 });
    expect(isNearConversationBottom(thread)).toBe(true);

    mockThreadMetrics(thread, { scrollHeight: 800, clientHeight: 200, scrollTop: 120 });
    expect(isNearConversationBottom(thread)).toBe(false);
  });

  it('porta in fondo un nuovo messaggio se l’utente è già vicino al fondo', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    const thread = screen.getByLabelText('Conversazione dimostrativa');
    const metrics = { scrollHeight: 900, clientHeight: 220, scrollTop: 680 };
    mockThreadMetrics(thread, metrics);
    fireEvent.scroll(thread);

    await user.click(screen.getByRole('button', { name: 'Le mie scadenze' }));

    expect(metrics.scrollTop).toBe(900);
  });

  it('non forza lo scroll se l’utente sta leggendo messaggi precedenti', async () => {
    const user = userEvent.setup();
    renderAssistente();
    await screen.findByRole('heading', { name: 'Assistente' });

    await user.click(screen.getByRole('button', { name: 'Le mie scadenze' }));
    await user.click(screen.getByRole('button', { name: 'Pratiche da seguire' }));

    const thread = screen.getByLabelText('Conversazione dimostrativa');
    const metrics = { scrollHeight: 900, clientHeight: 220, scrollTop: 80 };
    mockThreadMetrics(thread, metrics);
    fireEvent.scroll(thread);

    await user.click(screen.getByRole('button', { name: 'Documenti disponibili' }));

    expect(metrics.scrollTop).toBe(80);
  });
});
