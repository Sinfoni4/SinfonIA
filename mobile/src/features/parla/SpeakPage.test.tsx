import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { SpeakPage } from './SpeakPage';

import { SPEAK_FIXTURE } from '@/api/mock/speak-fixtures';
import { AppShell } from '@/app/shell/AppShell';
import { DemoHomePage } from '@/demo/DemoHomePage';
import { ActivityPage } from '@/features/attivita/ActivityPage';
import { PlaceholderPage } from '@/features/placeholders/PlaceholderPage';

function renderSpeak(path = '/parla', processingDelayMs = 0) {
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
            <Route path="parla" element={<SpeakPage processingDelayMs={processingDelayMs} />} />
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

async function goToTranscript(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'Parla' });
  await user.click(screen.getByRole('button', { name: 'Avvia simulazione vocale' }));
  await user.click(screen.getByRole('button', { name: 'Termina simulazione' }));
  expect(await screen.findByDisplayValue(SPEAK_FIXTURE.transcript)).toBeInTheDocument();
}

describe('Parla M3', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('mostra lo stato Pronto senza richiedere il microfono', async () => {
    renderSpeak();

    expect(await screen.findByRole('heading', { name: 'Parla' })).toBeInTheDocument();
    expect(screen.getByText('Tocca per parlare')).toBeInTheDocument();
    expect(
      screen.getByText("Descrivi un'attività, una scadenza o un promemoria"),
    ).toBeInTheDocument();
    expect(screen.getByText('Cooperativa Esempio')).toBeInTheDocument();
    expect(screen.queryByText(/TerreFVG/i)).not.toBeInTheDocument();
  });

  it('avvia la simulazione di ascolto', async () => {
    const user = userEvent.setup();
    renderSpeak();

    await screen.findByRole('heading', { name: 'Parla' });
    await user.click(screen.getByRole('button', { name: 'Avvia simulazione vocale' }));

    expect(screen.getAllByText('Ascolto simulato').length).toBeGreaterThan(0);
    expect(screen.getByText('Demo: nessun audio viene registrato')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Termina simulazione' })).toBeInTheDocument();
  });

  it('termina l’ascolto e passa alla trascrizione simulata', async () => {
    const user = userEvent.setup();
    renderSpeak();
    await goToTranscript(user);

    expect(screen.getByRole('region', { name: 'Trascrizione simulata' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verifica bozza' })).toBeInTheDocument();
  });

  it('apre la bozza dimostrativa e consente di modificare un campo', async () => {
    const user = userEvent.setup();
    renderSpeak();
    await goToTranscript(user);

    await user.click(screen.getByRole('button', { name: 'Verifica bozza' }));
    expect(screen.getByRole('heading', { name: 'Parla' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Verificare documenti pratica di esempio')).toBeInTheDocument();

    const title = screen.getByLabelText('Titolo');
    await user.clear(title);
    await user.type(title, 'Titolo dimostrativo modificato');
    expect(screen.getByDisplayValue('Titolo dimostrativo modificato')).toBeInTheDocument();
  });

  it('conferma la simulazione senza persistenza', async () => {
    const user = userEvent.setup();
    renderSpeak();
    await goToTranscript(user);
    await user.click(screen.getByRole('button', { name: 'Verifica bozza' }));
    await user.click(screen.getByRole('button', { name: 'Conferma simulazione' }));

    expect(screen.getByRole('region', { name: 'Conferma simulata' })).toHaveTextContent(
      'Simulazione completata. Nessun promemoria è stato salvato.',
    );
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('annulla e torna allo stato iniziale', async () => {
    const user = userEvent.setup();
    renderSpeak();
    await goToTranscript(user);
    await user.click(screen.getByRole('button', { name: 'Verifica bozza' }));
    await user.click(screen.getByRole('button', { name: 'Annulla' }));

    expect(screen.getByText('Tocca per parlare')).toBeInTheDocument();
    expect(screen.queryByDisplayValue(SPEAK_FIXTURE.transcript)).not.toBeInTheDocument();
  });

  it('mantiene la navigazione tra le sezioni', async () => {
    const user = userEvent.setup();
    renderSpeak();

    await screen.findByRole('heading', { name: 'Parla' });
    await user.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByRole('heading', { name: 'Cooperativa Esempio' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Attività' }));
    expect(await screen.findByRole('heading', { name: 'Attività' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Parla' }));
    expect(await screen.findByRole('heading', { name: 'Parla' })).toBeInTheDocument();
  });
});

describe('Parla M3.1', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('mantiene la scadenza mock futura, lavorativa e allineata alla trascrizione', () => {
    const due = new Date(2026, 11, 28);

    expect(SPEAK_FIXTURE.draft.dueLabel).toBe('lunedì 28 dicembre 2026');
    expect(SPEAK_FIXTURE.transcript).toContain(SPEAK_FIXTURE.draft.dueLabel);
    expect(SPEAK_FIXTURE.draft.description).toContain(SPEAK_FIXTURE.draft.dueLabel);
    expect(due.getDay()).toBe(1);
    expect(due.getTime()).toBeGreaterThan(new Date(2026, 11, 20).getTime());
    expect(SPEAK_FIXTURE.draft.dueLabel).not.toMatch(/25 dicembre|Natale|venerdì/i);
  });

  it('annulla durante l’elaborazione senza aprire la trascrizione', async () => {
    const user = userEvent.setup();
    renderSpeak('/parla', 400);

    await screen.findByRole('heading', { name: 'Parla' });
    await user.click(screen.getByRole('button', { name: 'Avvia simulazione vocale' }));
    await user.click(screen.getByRole('button', { name: 'Termina simulazione' }));
    expect(screen.getAllByText('Elaborazione della richiesta').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: 'Annulla' }));
    expect(screen.getByText('Tocca per parlare')).toBeInTheDocument();

    await new Promise((resolve) => {
      window.setTimeout(resolve, 500);
    });

    expect(screen.getByText('Tocca per parlare')).toBeInTheDocument();
    expect(screen.queryByDisplayValue(SPEAK_FIXTURE.transcript)).not.toBeInTheDocument();
  });

  it('interrompe l’ascolto uscendo da Parla e torna allo stato iniziale', async () => {
    const user = userEvent.setup();
    renderSpeak();

    await screen.findByRole('heading', { name: 'Parla' });
    await user.click(screen.getByRole('button', { name: 'Avvia simulazione vocale' }));
    expect(screen.getByRole('button', { name: 'Termina simulazione' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByRole('heading', { name: 'Cooperativa Esempio' })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: 'Parla' }));
    expect(await screen.findByRole('heading', { name: 'Parla' })).toBeInTheDocument();
    expect(screen.getByText('Tocca per parlare')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Termina simulazione' })).not.toBeInTheDocument();
  });

  it('interrompe l’elaborazione uscendo da Parla e non apre la trascrizione al ritorno', async () => {
    const user = userEvent.setup();
    renderSpeak('/parla', 400);

    await screen.findByRole('heading', { name: 'Parla' });
    await user.click(screen.getByRole('button', { name: 'Avvia simulazione vocale' }));
    await user.click(screen.getByRole('button', { name: 'Termina simulazione' }));
    expect(screen.getAllByText('Elaborazione della richiesta').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('link', { name: 'Attività' }));
    expect(await screen.findByRole('heading', { name: 'Attività' })).toBeInTheDocument();

    await new Promise((resolve) => {
      window.setTimeout(resolve, 500);
    });

    await user.click(screen.getByRole('link', { name: 'Parla' }));
    expect(await screen.findByRole('heading', { name: 'Parla' })).toBeInTheDocument();
    expect(screen.getByText('Tocca per parlare')).toBeInTheDocument();
    expect(screen.queryByDisplayValue(SPEAK_FIXTURE.transcript)).not.toBeInTheDocument();
  });

  it('ripristina la bozza dopo una nuova simulazione', async () => {
    const user = userEvent.setup();
    renderSpeak();
    await goToTranscript(user);
    await user.click(screen.getByRole('button', { name: 'Verifica bozza' }));

    const title = screen.getByLabelText('Titolo');
    await user.clear(title);
    await user.type(title, 'Titolo dimostrativo modificato');
    await user.click(screen.getByRole('button', { name: 'Conferma simulazione' }));
    await user.click(screen.getByRole('button', { name: 'Nuova simulazione' }));

    await goToTranscript(user);
    await user.click(screen.getByRole('button', { name: 'Verifica bozza' }));
    expect(screen.getByDisplayValue(SPEAK_FIXTURE.draft.title)).toBeInTheDocument();
    expect(screen.getByDisplayValue(SPEAK_FIXTURE.draft.dueLabel)).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Titolo dimostrativo modificato')).not.toBeInTheDocument();
  });
});
